import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { schema as tables } from "@dairis/db";
import type { ChatScenario, GoldFile, LiveFile, SurveyFile } from "@dairis/scenarios";
import { writeAudit } from "../audit/index.js";
import type { AppEnv, Db } from "../context.js";
import { runWithEscalation, type EscalationOutcome } from "./escalation.js";
import { AnthropicAirisModel, ANTHROPIC_DEFAULT_BASE_URL, ANTHROPIC_DEFAULT_MODEL, ANTHROPIC_DEFAULT_REFERENCE_MODEL } from "./anthropic.js";
import { MockAirisModel } from "./mock.js";
import { OpenAiAirisModel, OPENAI_DEFAULT_BASE_URL, OPENAI_DEFAULT_MODEL, OPENAI_DEFAULT_REFERENCE_MODEL } from "./openai.js";
import { setUsdToMyr } from "./prices.js";
import type { AirisModel, AirisRoute, AirisRunResult, AirisTask } from "./types.js";
import { worldOfChatId } from "../live/world.js";
import { currentCorrelationId } from "../observability/correlation.js";
import { mockPromptVersion, promptVersion } from "./prompts.js";
import { ProviderError } from "./real.js";

export const DEFAULT_THRESHOLD = 0.8;

/** What was asked for, what is running, and why they differ. Never holds key material. */
export interface ProviderInfo {
  requested: string;
  /** The provider actually in use: mock, openai or anthropic. */
  active: AirisModel["provider"];
  /** False when a real provider was requested but could not be set up (its key is missing). */
  ready: boolean;
  note?: string;
}

export interface Models {
  primary: AirisModel;
  reference: AirisModel;
  info?: ProviderInfo;
}

const nonEmpty = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/** Free-text mode: typed replies are checked as written and the model plays the customer. Off unless FREE_TEXT_MODE=true. */
export const freeTextOn = (env: AppEnv) => String(env.FREE_TEXT_MODE ?? "").toLowerCase() === "true";

/**
 * Chooses the provider from AI_PROVIDER: mock (default, offline), anthropic or openai.
 * A real provider without its key does not stop the API: it falls back to mock, logs one warning (never any key text)
 * and says so in GET /v1/meta. An unknown AI_PROVIDER is still a configuration error.
 */
export function createModels(env: AppEnv, scenarios: ChatScenario[], surveys?: SurveyFile, gold?: GoldFile, live?: LiveFile, quiet = false): Models {
  const requested = (env.AI_PROVIDER ?? "mock").trim().toLowerCase() || "mock";
  setUsdToMyr(env.USD_TO_MYR);
  const mock = (info: ProviderInfo): Models => ({
    primary: new MockAirisModel({ scenarios, surveys, gold, live, model: "mock-airis-1" }),
    reference: new MockAirisModel({ scenarios, surveys, gold, live, model: "mock-airis-ref-1", confidenceBoost: 0.02 }),
    info,
  });
  if (requested === "mock") return mock({ requested, active: "mock", ready: true });
  if (requested !== "openai" && requested !== "anthropic") throw new Error(`Unknown AI_PROVIDER "${env.AI_PROVIDER}". Use "mock", "anthropic" or "openai".`);

  const keyName = requested === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
  const apiKey = nonEmpty(requested === "anthropic" ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY);
  if (!apiKey) {
    const note = `AI_PROVIDER=${requested} was requested but ${keyName} is not set, so Airis is using the Mock provider.`;
    if (!quiet) console.warn(`[airis] ${note}`);
    return mock({ requested, active: "mock", ready: false, note });
  }
  const timeoutMs = Number(env.AI_TIMEOUT_MS) > 0 ? Number(env.AI_TIMEOUT_MS) : undefined;
  const retryDelayMs = env.AI_RETRY_DELAY_MS !== undefined && env.AI_RETRY_DELAY_MS !== "" && Number(env.AI_RETRY_DELAY_MS) >= 0 ? Number(env.AI_RETRY_DELAY_MS) : undefined;
  if (requested === "anthropic") {
    const base = { apiKey, baseUrl: nonEmpty(env.ANTHROPIC_BASE_URL) ?? ANTHROPIC_DEFAULT_BASE_URL, timeoutMs, retryDelayMs, effort: env.ANTHROPIC_EFFORT };
    return {
      primary: new AnthropicAirisModel({ ...base, model: nonEmpty(env.ANTHROPIC_MODEL) ?? ANTHROPIC_DEFAULT_MODEL }),
      reference: new AnthropicAirisModel({ ...base, model: nonEmpty(env.ANTHROPIC_REFERENCE_MODEL) ?? ANTHROPIC_DEFAULT_REFERENCE_MODEL }),
      info: { requested, active: "anthropic", ready: true },
    };
  }
  const base = { apiKey, baseUrl: nonEmpty(env.OPENAI_BASE_URL) ?? OPENAI_DEFAULT_BASE_URL, timeoutMs, retryDelayMs };
  return {
    primary: new OpenAiAirisModel({ ...base, model: nonEmpty(env.OPENAI_MODEL) ?? OPENAI_DEFAULT_MODEL }),
    reference: new OpenAiAirisModel({ ...base, model: nonEmpty(env.OPENAI_REFERENCE_MODEL) ?? OPENAI_DEFAULT_REFERENCE_MODEL }),
    info: { requested, active: "openai", ready: true },
  };
}

/**
 * Live mode (docs/live-ewallet.md section 4): AI_PROVIDER_LIVE (default AI_PROVIDER) serves every AI task of e-wallet chats.
 * The Mock provider reads the persona-level scenarios. Without its key a real provider falls back to Mock, as for AI_PROVIDER.
 */
export function createLiveModels(env: AppEnv, personaScenarios: ChatScenario[], live: LiveFile): Models {
  const asked = nonEmpty(env.AI_PROVIDER_LIVE) ?? env.AI_PROVIDER;
  // With no AI_PROVIDER_LIVE the main provider has already warned about a missing key.
  return createModels({ ...env, AI_PROVIDER: asked }, personaScenarios, undefined, undefined, live, !nonEmpty(env.AI_PROVIDER_LIVE));
}

/** Adds what the model needs for an e-wallet chat to an AI input (the world, the best-matching articles, the last customer words). Supplied by the Live module. */
export type LiveEnrich = (task: AirisTask, input: unknown, chatId: string) => unknown;

export interface RunMeta {
  chatId?: string;
  evaluationId?: string;
  actor?: string;
  /** LM3: the estimated size of the full chat history in tokens (4 characters per token), stored beside the tokens actually sent. */
  fullHistoryTokensEst?: number;
}

export interface AiOutcome<T> {
  output: T;
  confidence: number;
  model: string;
  route: AirisRoute;
  /** Every model call made, in order (the escalation ladder), as metered. */
  calls: Array<{ provider: AirisModel["provider"]; model: string; confidence: number; tokensIn: number; tokensOut: number; costRm: number }>;
}

/** Runs tasks with escalation and meters every call: one ai_usage row and one audit_events row per model call. */
export class AiService {
  constructor(
    private db: Db,
    private models: Models,
    readonly threshold: number,
    private live?: Models,
    private enrich?: LiveEnrich,
  ) {}

  get provider() {
    return this.models.primary.provider;
  }

  /** The primary model that serves this chat (response validation names it when a check was served from the cache). */
  modelFor(chatId?: string | null): string {
    return this.modelsFor(chatId).primary.model;
  }

  /** The provider that serves this chat: the live one for e-wallet chats, the main one otherwise. */
  providerFor(chatId?: string | null): AirisModel["provider"] {
    return this.modelsFor(chatId).primary.provider;
  }

  private modelsFor(chatId?: string | null): Models {
    return this.live && worldOfChatId(this.db, chatId) === "ewallet" ? this.live : this.models;
  }

  /** What serves Live chats: requested, active and whether it is ready (a real provider without its key falls back to Mock). */
  get liveInfo(): ProviderInfo {
    const m = this.live ?? this.models;
    return m.info ?? { requested: m.primary.provider, active: m.primary.provider, ready: true };
  }

  get info(): ProviderInfo {
    return this.models.info ?? { requested: this.provider, active: this.provider, ready: true };
  }

  /** LM4: a result served from the cache. No model call: one ai_usage row with cache_hit and no tokens, and audit ai.cache_hit. */
  recordCacheHit(task: AirisTask, meta: RunMeta & { version: number }) {
    this.db.insert(tables.aiUsage).values({ id: `use-${randomUUID()}`, evaluationId: null, task, provider: this.provider, model: this.models.primary.model, tokensIn: 0, tokensOut: 0, transcriptionMin: 0, costRm: 0, at: new Date().toISOString(), chatId: meta.chatId ?? null, tokensCached: 0, fullHistoryTokensEst: meta.fullHistoryTokensEst ?? null, cacheHit: true, correlationId: currentCorrelationId(), promptVersion: null, latencyMs: 0 }).run();
    writeAudit(this.db, { actor: meta.actor ?? "airis", action: "ai.cache_hit", target: meta.chatId ?? null, payload: { task, version: meta.version } });
  }

  /**
   * Runs one task with escalation and meters every model call as it was made: one ai_usage row (with the correlation id, the prompt
   * version and the latency) and one ai.call audit row each. A call that throws (a provider error, a timeout, a broken fake) is metered
   * too, with its error class only (never the message, the key or the prompt), and the error is thrown on so the caller's fallback runs.
   */
  async run<T>(task: AirisTask, input: unknown, schema: z.ZodType<T>, meta: RunMeta = {}): Promise<AiOutcome<T>> {
    const ewallet = !!meta.chatId && worldOfChatId(this.db, meta.chatId) === "ewallet";
    const models = ewallet && this.live ? this.live : this.models;
    const prepared = ewallet && this.enrich ? this.enrich(task, input, meta.chatId!) : input;
    const made: MadeCall[] = [];
    let out: EscalationOutcome<T> | undefined;
    try {
      out = await runWithEscalation(metered(models.primary, made), metered(models.reference, made), task, prepared, schema, this.threshold);
    } finally {
      this.meter(task, prepared, meta, made, out?.route);
    }
    return {
      output: out.result.output,
      confidence: out.result.confidence,
      model: out.result.model,
      route: out.route,
      calls: out.calls.map((c) => ({ provider: c.model.provider, model: c.result.model, confidence: c.result.confidence, tokensIn: c.result.tokensIn, tokensOut: c.result.tokensOut, costRm: c.result.costRm })),
    };
  }

  /** One ai_usage row and one ai.call audit row per call made, in order. The last answered call carries the route; earlier ones were escalated. */
  private meter(task: AirisTask, input: unknown, meta: RunMeta, made: MadeCall[], finalRoute: AirisRoute | undefined) {
    const at = new Date().toISOString();
    const correlationId = currentCorrelationId();
    made.forEach((c, n) => {
      const r = c.result;
      const version = r?.promptVersion ?? (c.model.provider === "mock" ? mockPromptVersion(task, input) : promptVersion(task, input));
      // A real provider that answered with its safe fallback (timeout, HTTP error, unusable JSON) reports a fixed code in note: a failure too.
      const error = c.error ?? r?.note ?? null;
      const model = r?.model ?? c.model.model;
      const latencyMs = Math.max(0, Math.round(c.latencyMs));
      this.db
        .insert(tables.aiUsage)
        .values({ id: `use-${randomUUID()}`, evaluationId: meta.evaluationId ?? null, task, provider: c.model.provider, model, tokensIn: r?.tokensIn ?? 0, tokensOut: r?.tokensOut ?? 0, transcriptionMin: 0, costRm: r?.costRm ?? 0, at, chatId: meta.chatId ?? null, tokensCached: r?.tokensCached ?? 0, fullHistoryTokensEst: meta.fullHistoryTokensEst ?? null, cacheHit: false, correlationId, promptVersion: version, latencyMs })
        .run();
      const route = !r ? "failed" : n === made.length - 1 && finalRoute ? finalRoute : "escalated";
      writeAudit(this.db, {
        actor: meta.actor ?? "airis",
        action: "ai.call",
        target: meta.chatId ?? meta.evaluationId ?? null,
        payload: r
          ? { task, provider: c.model.provider, model, confidence: r.confidence, tokensIn: r.tokensIn, tokensOut: r.tokensOut, ...(r.tokensCached ? { tokensCached: r.tokensCached } : {}), costRm: r.costRm, latencyMs, promptVersion: version, ...(r.note ? { note: r.note } : {}), ...(error ? { error } : {}), route }
          : { task, provider: c.model.provider, model, tokensIn: 0, tokensOut: 0, costRm: 0, latencyMs, promptVersion: version, error, route },
      });
    });
  }
}

/** A model call as it was made: its result, or the class of the error it threw, and how long it took. */
interface MadeCall {
  model: AirisModel;
  result?: AirisRunResult<unknown>;
  error?: string;
  latencyMs: number;
}

/** Wraps a model so every call is recorded in made as it happens, including one that throws (which still throws). */
function metered(m: AirisModel, made: MadeCall[]): AirisModel {
  return {
    provider: m.provider,
    model: m.model,
    async run<U>(task: AirisTask, input: unknown, schema: z.ZodType<U>): Promise<AirisRunResult<U>> {
      const started = Date.now();
      try {
        const result = await m.run(task, input, schema);
        made.push({ model: m, result, latencyMs: result.latencyMs ?? Date.now() - started });
        return result;
      } catch (err) {
        made.push({ model: m, error: errorClass(err), latencyMs: Date.now() - started });
        throw err;
      }
    },
  };
}

/** Why a model call failed, as a short fixed word: the provider's code (http_500, timeout), else the error's class name. Never its message, which could hold a key or the prompt. */
export function errorClass(err: unknown): string {
  if (err instanceof ProviderError) return err.code;
  const name = (err as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  const safe = (v: unknown) => typeof v === "string" && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(v);
  if (safe(name)) return name as string;
  const ctor = (err as object | null)?.constructor?.name;
  return safe(ctor) ? (ctor as string) : "error";
}

export function thresholdFrom(env: AppEnv): number {
  const n = Number(env.AI_CONFIDENCE_THRESHOLD ?? DEFAULT_THRESHOLD);
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : DEFAULT_THRESHOLD;
}
