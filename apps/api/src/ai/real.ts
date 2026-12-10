import type { z } from "zod";
import { costRm, ensurePriced } from "./prices.js";
import { envelopeSchema, normalizeOutput, promptVersion, systemPromptFor } from "./prompts.js";
import type { AirisModel, AirisRunResult, AirisTask } from "./types.js";

export interface RealModelOptions {
  /** Held in this object only. Never logged, never returned, never put in an error message. */
  apiKey: string;
  baseUrl: string;
  model: string;
  /** Per request (default 20 s). A timeout is not retried: the result is low confidence at once. */
  timeoutMs?: number;
  /** Wait before the single retry on 429 or 5xx (default 600 ms, or the provider's retry-after, capped at 5 s). */
  retryDelayMs?: number;
  /** Tests only. */
  fetchImpl?: typeof fetch;
}

/** What one provider call gives back, in provider-neutral form. */
export interface RawReply {
  /** The model's JSON text. */
  text: string;
  tokensIn: number;
  tokensOut: number;
  /** Cached input tokens (included in tokensIn). */
  tokensCached?: number;
  /** Set when the provider declined or cut the answer off (so there is no usable JSON). */
  stopped?: "refusal" | "max_tokens";
}

/** A safe answer for each task when the model could not give a usable one, so a chat never crashes. Always paired with confidence 0. */
export const FALLBACK_OUTPUT: Record<AirisTask, unknown> = {
  handover_summary: { path: "", summary: "", intent: "unknown", language: "English" },
  message_check: { result: "blocked", reason: "check_unavailable", rewrite: "Please rephrase your message and send it again." },
  abuse_detect: { abusive: false, severity: "none" },
  emotion: { emotion: "Neutral" },
  suggest_reply: { reply: "" },
  case_check: { action: "new", reasons: ["The model could not check this case"], confidence: 0, verdict: "New Case", tone: "ok" },
  survey_insight: { score: 3, sentiment: "Mixed", themes: [], effort: { level: "medium", text: "Medium: not assessed" } },
  evaluate: { finding: "Needs Human Review", rationale: "The model did not give a usable answer.", evidence: [], recommendation: "Send to a human reviewer.", risk: "low" },
  play_customer: { text: "Sorry, could you say that again?" },
  survey_reply: { score: 3, text: "Thank you for asking." },
  // No usable draft: the route sees zero steps and tells the reviewer to write it by hand.
  context_analysis: { summary: "", intent: "unknown", language: "English" },
  articulate: { versions: [] },
  articulate_custom: { text: "" },
  playbook_draft: { draft: { categoryId: "", scenarioId: "", title: "Draft Unavailable", goldCaseIds: [], appliesWhen: "", verify: [], steps: [], escalateWhen: "", closeWhen: "" }, differences: [] },
};

export class ProviderError extends Error {
  constructor(
    /** A short fixed code such as http_429 or timeout. Never provider text, which can echo a key. */
    readonly code: string,
    readonly retryable = false,
    readonly retryAfterMs?: number,
  ) {
    super(code);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clamp01 = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/**
 * Shared behaviour of the real providers: the system prompt per task, JSON validated by the task's zod schema,
 * a self-reported confidence clamped to 0..1, one retry on 429 or 5xx, a timeout, and metering from the usage the provider reports.
 * A provider adapter only builds the HTTP request and reads the reply.
 */
export abstract class RealAirisModel implements AirisModel {
  abstract readonly provider: "openai" | "anthropic";
  readonly model: string;
  protected readonly timeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly doFetch: typeof fetch;

  constructor(protected readonly opts: RealModelOptions) {
    this.model = opts.model;
    ensurePriced(opts.model);
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.retryDelayMs = opts.retryDelayMs ?? 600;
    this.doFetch = opts.fetchImpl ?? fetch;
  }

  /** The URL, headers (this is where the key goes) and JSON body of one request. */
  protected abstract buildRequest(system: string, user: string, jsonSchema: Record<string, unknown>, summary?: string): { url: string; headers: Record<string, string>; body: unknown };
  protected abstract readReply(json: unknown): RawReply;

  async run<T>(task: AirisTask, input: unknown, schema: z.ZodType<T>): Promise<AirisRunResult<T>> {
    const started = Date.now();
    let cachedTokens = 0;
    const done = (output: unknown, confidence: number, tokensIn: number, tokensOut: number, note?: string): AirisRunResult<T> => ({
      output: output as T,
      confidence,
      model: this.model,
      tokensIn,
      tokensOut,
      tokensCached: cachedTokens,
      costRm: costRm(this.model, tokensIn, tokensOut, cachedTokens),
      latencyMs: Date.now() - started,
      promptVersion: promptVersion(task, input),
      ...(note ? { note } : {}),
    });

    let raw: RawReply;
    try {
      raw = await this.callWithRetry(task, input);
    } catch (e) {
      return done(FALLBACK_OUTPUT[task], 0, 0, 0, e instanceof ProviderError ? e.code : "provider_error");
    }
    cachedTokens = Math.min(raw.tokensCached ?? 0, raw.tokensIn);
    if (raw.stopped) return done(FALLBACK_OUTPUT[task], 0, raw.tokensIn, raw.tokensOut, raw.stopped);

    let envelope: { output?: unknown; confidence?: unknown };
    try {
      envelope = JSON.parse(raw.text);
    } catch {
      return done(FALLBACK_OUTPUT[task], 0, raw.tokensIn, raw.tokensOut, "invalid_json");
    }
    const parsed = schema.safeParse(normalizeOutput(task, envelope?.output));
    if (!parsed.success) return done(FALLBACK_OUTPUT[task], 0, raw.tokensIn, raw.tokensOut, "schema_mismatch");
    return done(parsed.data, clamp01(envelope.confidence), raw.tokensIn, raw.tokensOut);
  }

  private async callWithRetry(task: AirisTask, input: unknown): Promise<RawReply> {
    try {
      return await this.callOnce(task, input);
    } catch (e) {
      if (!(e instanceof ProviderError) || !e.retryable) throw e;
      await sleep(Math.min(5000, e.retryAfterMs ?? this.retryDelayMs));
      return this.callOnce(task, input);
    }
  }

  private async callOnce(task: AirisTask, input: unknown): Promise<RawReply> {
    // LM6: the stable part (system prompt plus the conversation summary) goes first so the provider can cache it.
    const summary = typeof (input as { summary?: unknown } | null)?.summary === "string" ? (input as { summary: string }).summary : undefined;
    const req = this.buildRequest(systemPromptFor(task, input), JSON.stringify({ task, input }), envelopeSchema(task), summary);
    const signal = AbortSignal.timeout(this.timeoutMs);
    let res: Response;
    try {
      res = await this.doFetch(req.url, { method: "POST", headers: { "content-type": "application/json", ...req.headers }, body: JSON.stringify(req.body), signal });
    } catch (e) {
      const name = (e as { name?: string }).name;
      throw new ProviderError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network_error");
    }
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      const after = Number(res.headers.get("retry-after"));
      // The response body is never read into an error: providers can echo part of a key in it.
      throw new ProviderError(`http_${res.status}`, retryable, Number.isFinite(after) && after > 0 ? after * 1000 : undefined);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new ProviderError("bad_response");
    }
    return this.readReply(json);
  }
}
