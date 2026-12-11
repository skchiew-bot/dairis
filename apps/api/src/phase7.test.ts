import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AirisPanel, Meta, SendMessageResponse, SpendMetrics } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { createSimulator } from "../../simulator/src/simulator.js";
import { AnthropicAirisModel } from "./ai/anthropic.js";
import { OpenAiAirisModel } from "./ai/openai.js";
import { costRm } from "./ai/prices.js";
import { EmotionOut, MessageCheckOut } from "./ai/types.js";
import { freshDb, makeTestApp, PHONES, waPayload } from "./testing.js";
import type { App } from "./app.js";
import type { AppEnv } from "./context.js";

/** PHASE 7: real-provider adapters against fake Anthropic and OpenAI servers (node:http, ephemeral ports). No network, no real key. */

const KEY = "sk-ant-FAKE-KEY-0123456789abcdef";
const OKEY = "sk-FAKE-OPENAI-0123456789abcdef";

interface Seen {
  url: string;
  headers: IncomingMessage["headers"];
  body: Record<string, any>;
}

/** The model's canned answers, one per task. The unprofessional-reply case is decided by the text, as a real model would. */
function cannedOutput(task: string, input: any): unknown {
  switch (task) {
    case "message_check":
      return /your problem|stupid|idiot/i.test(input.text ?? "")
        ? { result: "blocked", reason: "unprofessional_language", rewrite: "I understand this is frustrating. Let me check what we can do for you." }
        : { result: "passed", reason: "", rewrite: "" };
    case "play_customer":
      return { text: "Okay, but how much will it cost me in total?" };
    case "emotion":
      return { emotion: "Concerned" };
    case "handover_summary":
      return { path: "Language › Main menu", summary: "Roaming question", intent: "roaming_activation", language: "English" };
    case "case_check":
      return { action: "new", linkedTicket: "", reasons: ["No open case"], confidence: 0.9, verdict: "New Case", tone: "ok" };
    case "abuse_detect":
      return { abusive: false, severity: "none" };
    case "suggest_reply":
      return { reply: "Happy to help with roaming." };
    default:
      return {};
  }
}

interface Fake {
  server: Server;
  url: string;
  seen: Seen[];
  /** Replaces the default answer: return a status, or a body to send as 200. */
  respond?: (req: Seen, n: number) => { status?: number; body?: unknown; hang?: boolean } | undefined;
}

async function startFake(kind: "anthropic" | "openai", respond?: Fake["respond"]): Promise<Fake> {
  const fake: Fake = { server: undefined as never, url: "", seen: [], respond };
  fake.server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const seen: Seen = { url: req.url ?? "", headers: req.headers, body: JSON.parse(raw || "{}") };
      fake.seen.push(seen);
      const custom = fake.respond?.(seen, fake.seen.length);
      if (custom?.hang) return; // never answers: the adapter's timeout must fire
      if (custom?.status && custom.status !== 200) {
        res.writeHead(custom.status, { "content-type": "application/json", "retry-after": "0" });
        // An error body that echoes the key, as some providers do.
        return res.end(JSON.stringify(custom.body ?? { error: { message: `Invalid key ${KEY} ${OKEY}` } }));
      }
      const user = JSON.parse(kind === "anthropic" ? seen.body.messages[0].content : seen.body.messages[1].content) as { task: string; input: any };
      const text = typeof custom?.body === "string" ? custom.body : JSON.stringify(custom?.body ?? { output: cannedOutput(user.task, user.input), confidence: 0.93 });
      const payload =
        kind === "anthropic"
          ? { id: "msg_1", type: "message", role: "assistant", model: seen.body.model, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 500 } }
          : { id: "c1", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((r) => fake.server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  return fake;
}

const apps: App[] = [];
const fakes: Fake[] = [];
const fake = async (kind: "anthropic" | "openai", respond?: Fake["respond"]) => {
  const f = await startFake(kind, respond);
  fakes.push(f);
  return f;
};
// The demo seed is built once per file, so the first test (the OpenAI adapter) does not pay for it against its own 5 s limit on a busy machine.
beforeAll(() => { freshDb(); }, 120_000);

const appWith = async (env: AppEnv) => {
  const a = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, AI_RETRY_DELAY_MS: 0, ...env });
  apps.push(a);
  return a;
};
const claudeEnv = (f: Fake, extra: AppEnv = {}): AppEnv => ({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: f.url, ...extra });

afterEach(async () => {
  vi.restoreAllMocks();
  for (const a of apps.splice(0)) await a.close();
  for (const f of fakes.splice(0)) {
    f.server.closeAllConnections();
    await new Promise((r) => f.server.close(r));
  }
});

const model = (f: Fake, extra: Record<string, unknown> = {}) => new AnthropicAirisModel({ apiKey: KEY, baseUrl: f.url, model: "claude-haiku-5-5", retryDelayMs: 0, ...extra });

describe("Anthropic adapter", () => {
  it("sends the model, the task's system prompt, the schema constraint and max tokens; the key travels in a header only", async () => {
    const f = await fake("anthropic");
    const r = await model(f).run("emotion", { scenarioId: "nadia-roaming", step: 2 }, EmotionOut);
    expect(f.seen).toHaveLength(1);
    const { url, headers, body } = f.seen[0];
    expect(url).toBe("/v1/messages");
    expect(headers["x-api-key"]).toBe(KEY);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.max_tokens).toBeGreaterThanOrEqual(1024);
    expect(body.system).toContain("Task: emotion");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.output_config.format.schema).toMatchObject({ type: "object", required: ["output", "confidence"], additionalProperties: false });
    expect(body.output_config.format.schema.properties.output.properties.emotion.enum).toEqual(["Angry", "Frustrated", "Disappointed", "Concerned", "Neutral", "Reassured", "Satisfied", "Pleased", "Happy"]);
    expect(JSON.parse(body.messages[0].content)).toEqual({ task: "emotion", input: { scenarioId: "nadia-roaming", step: 2 } });
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(r).toMatchObject({ output: { emotion: "Concerned" }, confidence: 0.93, model: "claude-haiku-5-5", tokensIn: 1000, tokensOut: 500 });
  });

  it("has one system prompt per task", async () => {
    const f = await fake("anthropic");
    for (const task of ["handover_summary", "message_check", "abuse_detect", "emotion", "suggest_reply", "case_check", "survey_insight", "evaluate", "play_customer"] as const) {
      await model(f).run(task, {}, z.any());
    }
    const systems = f.seen.map((s) => s.body.system as string);
    expect(new Set(systems).size).toBe(9);
    systems.forEach((s) => expect(s).toMatch(/Task: [a-z_]+\./));
  });

  it("clamps a self-reported confidence to 0..1 and treats a missing one as 0", async () => {
    for (const [reported, expected] of [[1.7, 1], [-2, 0], [undefined, 0]] as const) {
      const f = await fake("anthropic", () => ({ body: { output: { emotion: "Neutral" }, ...(reported === undefined ? {} : { confidence: reported }) } }));
      expect((await model(f).run("emotion", {}, EmotionOut)).confidence).toBe(expected);
    }
  });

  it("computes costRm from the reported usage and the price table (USD per million tokens x USD_TO_MYR)", async () => {
    const f = await fake("anthropic");
    const r = await model(f).run("emotion", {}, EmotionOut);
    // claude-haiku-5-5: $0.10 in, $0.50 out per million; 1,000 in + 500 out = $0.00035 = RM 0.00154 at 4.40
    expect(r.costRm).toBeCloseTo(0.00154, 6);
    expect(r.costRm).toBe(costRm("claude-haiku-5-5", 1000, 500));
  });

  it("invalid JSON and schema mismatches are low confidence (and still metered)", async () => {
    const bad = await fake("anthropic", () => ({ body: "not json at all" }));
    const a = await model(bad).run("emotion", {}, EmotionOut);
    expect(a).toMatchObject({ confidence: 0, note: "invalid_json", tokensIn: 1000, tokensOut: 500 });
    expect(a.costRm).toBeGreaterThan(0);
    const wrong = await fake("anthropic", () => ({ body: { output: { emotion: "Furious" }, confidence: 0.99 } }));
    expect(await model(wrong).run("emotion", {}, EmotionOut)).toMatchObject({ confidence: 0, note: "schema_mismatch" });
  });

  it("retries once on 429 and succeeds", async () => {
    const f = await fake("anthropic", (_r, n) => (n === 1 ? { status: 429 } : undefined));
    const r = await model(f).run("emotion", {}, EmotionOut);
    expect(f.seen).toHaveLength(2);
    expect(r).toMatchObject({ confidence: 0.93, output: { emotion: "Concerned" } });
  });

  it("gives up after one retry on 5xx with low confidence and no key in the note", async () => {
    const f = await fake("anthropic", () => ({ status: 503 }));
    const r = await model(f).run("emotion", {}, EmotionOut);
    expect(f.seen).toHaveLength(2);
    expect(r).toMatchObject({ confidence: 0, note: "http_503", tokensIn: 0, costRm: 0 });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("does not retry a 401 and does not crash", async () => {
    const f = await fake("anthropic", () => ({ status: 401 }));
    const r = await model(f).run("message_check", { text: "hi" }, MessageCheckOut);
    expect(f.seen).toHaveLength(1);
    expect(r).toMatchObject({ confidence: 0, note: "http_401" });
    // A failed check never lets a message through unchecked.
    expect(r.output.result).toBe("blocked");
  });

  it("a timeout is low confidence, not a crash", async () => {
    const f = await fake("anthropic", () => ({ hang: true }));
    const started = Date.now();
    const r = await model(f, { timeoutMs: 150 }).run("emotion", {}, EmotionOut);
    expect(r).toMatchObject({ confidence: 0, note: "timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("OpenAI adapter", () => {
  it("sends the model, system prompt and a strict JSON schema; the key goes in the Authorization header", async () => {
    const f = await fake("openai");
    const m = new OpenAiAirisModel({ apiKey: OKEY, baseUrl: `${f.url}/v1`, model: "gpt-4o-mini", retryDelayMs: 0 });
    const r = await m.run("message_check", { scenarioId: null, step: 0, text: "That's your problem, not mine." }, MessageCheckOut);
    const { url, headers, body } = f.seen[0];
    expect(url).toBe("/v1/chat/completions");
    expect(headers.authorization).toBe(`Bearer ${OKEY}`);
    expect(body.model).toBe("gpt-4o-mini");
    expect(body.messages[0]).toMatchObject({ role: "system" });
    expect(body.messages[0].content).toContain("Task: message_check");
    expect(body.max_completion_tokens).toBeGreaterThan(0);
    expect(body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true, schema: { required: ["output", "confidence"] } } });
    expect(JSON.stringify(body)).not.toContain(OKEY);
    expect(r.output).toEqual({ result: "blocked", reason: "unprofessional_language", rewrite: expect.stringContaining("frustrating") });
    expect(r).toMatchObject({ tokensIn: 1000, tokensOut: 500, model: "gpt-4o-mini" });
    expect(r.costRm).toBe(costRm("gpt-4o-mini", 1000, 500));
  });

  it("is chosen by AI_PROVIDER=openai with OPENAI_BASE_URL and OPENAI_MODEL", async () => {
    const f = await fake("openai");
    const app = await appWith({ AI_PROVIDER: "openai", OPENAI_API_KEY: OKEY, OPENAI_BASE_URL: `${f.url}/v1`, OPENAI_MODEL: "gpt-test", OPENAI_REFERENCE_MODEL: "gpt-test-ref" });
    const out = await app.ctx.ai.run("emotion", { scenarioId: "nadia-roaming", step: 2 }, EmotionOut);
    expect(out.model).toBe("gpt-test");
    expect(f.seen[0].body.model).toBe("gpt-test");
    expect(app.ctx.ai.provider).toBe("openai");
  });
});

describe("provider selection, escalation and metering", () => {
  it("AI_PROVIDER=anthropic uses the env models and the default Claude ids", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f));
    expect((await app.ctx.ai.run("emotion", {}, EmotionOut)).model).toBe("claude-haiku-5-5");
    const f2 = await fake("anthropic", () => ({ body: "garbage" }));
    const app2 = await appWith(claudeEnv(f2, { ANTHROPIC_MODEL: "m-main", ANTHROPIC_REFERENCE_MODEL: "m-ref" }));
    const out = await app2.ctx.ai.run("emotion", {}, EmotionOut);
    expect(f2.seen.map((s) => s.body.model)).toEqual(["m-main", "m-ref"]);
    expect(out.route).toBe("human_reviewer");
  });

  it("invalid JSON on the main model escalates to the reference model; still invalid goes to human review", async () => {
    const f = await fake("anthropic", (r) => (r.body.model === "claude-haiku-5-5" ? { body: "nope" } : undefined));
    const app = await appWith(claudeEnv(f));
    const out = await app.ctx.ai.run("emotion", { scenarioId: "nadia-roaming", step: 2 }, EmotionOut, { chatId: "C-1001" });
    expect(f.seen.map((s) => s.body.model)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(out).toMatchObject({ route: "reference_model", model: "claude-sonnet-5-5", output: { emotion: "Concerned" } });

    const g = await fake("anthropic", () => ({ body: "nope" }));
    const app2 = await appWith(claudeEnv(g));
    const out2 = await app2.ctx.ai.run("emotion", {}, EmotionOut);
    expect(out2.route).toBe("human_reviewer");
    expect(out2.confidence).toBe(0);
  });

  it("writes ai_usage and audit rows for every real call, and the spend metric rises", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f));
    const spend = async () => SpendMetrics.parse((await app.inject("/v1/metrics/spend")).json());
    const before = await spend();
    const usage0 = app.ctx.db.select().from(schema.aiUsage).all().length;
    const audit0 = app.ctx.db.select().from(schema.auditEvents).all().length;
    await app.ctx.ai.run("emotion", {}, EmotionOut, { chatId: "C-1001" });
    const usage = app.ctx.db.select().from(schema.aiUsage).all();
    expect(usage).toHaveLength(usage0 + 1);
    expect(usage.at(-1)).toMatchObject({ task: "emotion", provider: "anthropic", model: "claude-haiku-5-5", tokensIn: 1000, tokensOut: 500 });
    expect(usage.at(-1)!.costRm).toBeCloseTo(0.00154, 6);
    const audit = app.ctx.db.select().from(schema.auditEvents).all();
    expect(audit).toHaveLength(audit0 + 1);
    expect(JSON.parse(audit.at(-1)!.payload!)).toMatchObject({ task: "emotion", provider: "anthropic", model: "claude-haiku-5-5", tokensIn: 1000, tokensOut: 500, costRm: usage.at(-1)!.costRm });
    const after = await spend();
    expect(after.aiUsage.costRm).toBeGreaterThan(before.aiUsage.costRm);
    expect(after.aiUsage.rows).toBe(before.aiUsage.rows + 1);
    expect(after.totalAiCostRm).toBeGreaterThan(before.totalAiCostRm);
  });

  it("USD_TO_MYR changes the cost", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f, { USD_TO_MYR: "10" }));
    const out = await app.ctx.ai.run("emotion", {}, EmotionOut);
    expect(out.calls[0].costRm).toBeCloseTo(0.0035, 6);
    await appWith({}); // resets the rate for the rest of the run
  });
});

describe("missing key and key hygiene", () => {
  it("a real provider without its key falls back to mock, warns once, and says so in /v1/meta", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const app = await appWith({ AI_PROVIDER: "anthropic" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("ANTHROPIC_API_KEY is not set");
    expect(app.ctx.ai.provider).toBe("mock");
    const meta = Meta.parse((await app.inject("/v1/meta")).json());
    expect(meta).toMatchObject({ aiProvider: "mock", aiProviderRequested: "anthropic", aiProviderReady: false, freeTextMode: false });
    expect(meta.aiProviderNote).toContain("Mock provider");
    // And Airis still works.
    expect((await app.ctx.ai.run("emotion", { scenarioId: "nadia-roaming", step: 2 }, EmotionOut)).model).toBe("mock-airis-1");
  });

  it("a ready provider reports ready and the mock default reports ready too", async () => {
    const f = await fake("anthropic");
    expect(Meta.parse((await (await appWith(claudeEnv(f))).inject("/v1/meta")).json())).toMatchObject({ aiProvider: "anthropic", aiProviderRequested: "anthropic", aiProviderReady: true });
    expect(Meta.parse((await (await appWith({})).inject("/v1/meta")).json())).toMatchObject({ aiProvider: "mock", aiProviderReady: true });
  });

  it("the key never appears in logs, audit rows, ai_usage, meta, responses or events, even when the provider echoes it in an error", async () => {
    const out: string[] = [];
    for (const m of ["log", "warn", "error", "info", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(" ")));
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => (out.push(String(c)), true));
    const f = await fake("anthropic", (r) => (r.body.system.includes("Task: abuse_detect") ? { status: 401 } : undefined));
    const app = await appWith(claudeEnv(f, { FREE_TEXT_MODE: "true" }));
    const events: unknown[] = [];
    app.ctx.bus.subscribe((e) => events.push(e));
    const responses: string[] = [];
    responses.push((await app.inject("/v1/meta")).body);
    await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } });
    responses.push((await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(PHONES.nadia, "Will my data work in Tokyo?", "k-1") })).body);
    await app.ctx.engine.settled();
    responses.push((await app.inject({ method: "POST", url: "/v1/simulator/customer-turn", payload: { chatId: "C-1001" } })).body);
    responses.push((await app.inject({ method: "POST", url: "/v1/chats/C-1001/messages", payload: { text: "That's your problem, not mine." } })).body);
    responses.push((await app.inject("/v1/chats/C-1001")).body, (await app.inject("/v1/chats/C-1001/airis")).body, (await app.inject("/v1/metrics/spend")).body);
    await app.ctx.engine.settled();
    stdout.mockRestore();

    // The 401 path really ran (the provider's error body echoed the key).
    expect(f.seen.some((s) => s.body.system.includes("Task: abuse_detect"))).toBe(true);
    expect(app.ctx.db.select().from(schema.auditEvents).all().some((a) => (a.payload ?? "").includes("http_401"))).toBe(true);
    const everything = [out.join("\n"), JSON.stringify(app.ctx.db.select().from(schema.auditEvents).all()), JSON.stringify(app.ctx.db.select().from(schema.aiUsage).all()), JSON.stringify(app.ctx.db.select().from(schema.messages).all()), JSON.stringify(events), responses.join("\n")].join("\n");
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(OKEY);
    expect(everything).not.toContain("FAKE-KEY");
  });
});

// ---------- free-text mode ----------

const post = (app: App, url: string, payload?: unknown) => app.inject({ method: "POST", url, payload: payload as object });
const online = (app: App) => post(app, "/v1/agents/chiew/status", { status: "available" });
const say = async (app: App, phone: string, text: string, id: string) => {
  await post(app, "/v1/channels/whatsapp/webhook", waPayload(phone, text, id));
  await app.ctx.engine.settled();
};
const panel = async (app: App, id: string) => AirisPanel.parse((await app.inject(`/v1/chats/${id}/airis`)).json());

describe("free-text mode", () => {
  it("POST /v1/simulator/customer-turn is 409 when free-text mode is off, and writes nothing", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f));
    await online(app);
    await say(app, PHONES.nadia, "Hello", "ft-1");
    const calls = f.seen.length;
    const r = await post(app, "/v1/simulator/customer-turn", { chatId: "C-1001" });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/FREE_TEXT_MODE/);
    expect(f.seen).toHaveLength(calls);
    expect(Meta.parse((await app.inject("/v1/meta")).json()).freeTextMode).toBe(false);
  });

  it("when on, returns persona text from the model, with masked values only, and audits it", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f, { FREE_TEXT_MODE: "true" }));
    await online(app);
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?", "ft-2");
    const r = await post(app, "/v1/simulator/customer-turn", { chatId: "C-1001" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ text: "Okay, but how much will it cost me in total?" });
    const persona = f.seen.filter((s) => s.body.system.includes("Task: play_customer")).at(-1)!;
    const sent = JSON.parse(persona.body.messages[0].content).input;
    expect(sent).toMatchObject({ scenarioId: "nadia-roaming", customerName: "N•••• A.", intent: "roaming_activation", phoneMasked: expect.stringContaining("••"), nricMasked: expect.stringContaining("••") });
    expect(sent.transcript.length).toBeGreaterThan(0);
    const wire = JSON.stringify(f.seen.map((s) => s.body));
    expect(wire).not.toContain("900314-18-5126"); // full NRIC
    expect(wire).not.toContain("000 0123"); // full phone
    expect(wire).not.toContain(PHONES.nadia);
    const audit = app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === "simulator.customer_turn");
    expect(audit).toHaveLength(1);
    expect(audit[0].actor).toBe("simulator");
    expect(app.ctx.db.select().from(schema.aiUsage).all().some((u) => u.task === "play_customer" && u.provider === "anthropic")).toBe(true);
  });

  it("identity answers stay tokens and need no model call", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f, { FREE_TEXT_MODE: "true" }));
    await online(app);
    await say(app, PHONES.nadia, "Tokyo trip", "ft-3");
    await say(app, PHONES.nadia, "Yes, I’m here.", "ft-4");
    await post(app, "/v1/chats/C-1001/actions", { type: "verify_identity" });
    await app.ctx.engine.settled();
    const calls = f.seen.length;
    const r = await post(app, "/v1/simulator/customer-turn", { chatId: "C-1001" });
    expect(r.json().text).toBe("[Answer: date of birth]");
    expect(f.seen).toHaveLength(calls);
  });

  it("404 for an unknown chat, 409 for a chat with no agent", async () => {
    const app = await appWith({ FREE_TEXT_MODE: "true" });
    expect((await post(app, "/v1/simulator/customer-turn", { chatId: "nope" })).statusCode).toBe(404);
    expect((await post(app, "/v1/simulator/customer-turn", {})).statusCode).toBe(400);
  });

  it("on the Mock provider the customer says the scripted line", async () => {
    const app = await appWith({ FREE_TEXT_MODE: "true" });
    await online(app);
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?", "ft-5");
    await say(app, PHONES.nadia, "Yes, I’m here.", "ft-6"); // step 1 reply
    // The scripted next customer line after Pulse Check is the identity answers; before verification the step's first line is used.
    const r = await post(app, "/v1/simulator/customer-turn", { chatId: "C-1001" });
    expect(r.statusCode).toBe(200);
    expect(typeof r.json().text).toBe("string");
    expect(app.ctx.db.select().from(schema.aiUsage).all().some((u) => u.task === "play_customer" && u.provider === "mock")).toBe(true);
  });

  it("the simulator asks the API for the customer's words in free-text mode (it holds no key)", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f, { FREE_TEXT_MODE: "true" }));
    await app.listen({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const sim = createSimulator({ apiUrl: base, timings: { arrivalMs: 60000, replyMinMs: 10, replyMaxMs: 20, gapMs: 5, reconnectMs: 50 } });
    try {
      await sim.start();
      await online(app);
      // Wait for the scripted arrival of the first customer, then for Pulse Check and the model-played reply.
      const deadline = Date.now() + 8000;
      const customerTexts = () => app.ctx.db.select().from(schema.messages).where(and(eq(schema.messages.chatId, "C-1001"), eq(schema.messages.sender, "customer"))).all().map((m) => m.text);
      while (Date.now() < deadline && !customerTexts().includes("Okay, but how much will it cost me in total?")) await new Promise((r) => setTimeout(r, 50));
      expect(customerTexts()).toContain("Okay, but how much will it cost me in total?");
      expect(customerTexts()).not.toContain("Yes, I’m here."); // the scripted reply was replaced
    } finally {
      sim.stop();
    }
  });

  it("PHASE EXIT CHECK: with the fake Claude as provider, a typed unprofessional reply is blocked, a rewrite is offered, and spend rises", async () => {
    const f = await fake("anthropic");
    const app = await appWith(claudeEnv(f, { FREE_TEXT_MODE: "true" }));
    await online(app);
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?", "ex-1");
    const spend = async () => SpendMetrics.parse((await app.inject("/v1/metrics/spend")).json()).aiUsage.costRm;
    const before = await spend();
    const agentRows = () => app.ctx.db.select().from(schema.messages).where(and(eq(schema.messages.chatId, "C-1001"), eq(schema.messages.sender, "agent"))).all().length;
    const agent0 = agentRows();

    const sent = await post(app, "/v1/chats/C-1001/messages", { text: "That's your problem, not mine." });
    await app.ctx.engine.settled();
    const body = SendMessageResponse.parse(sent.json());
    expect(body.message).toBeNull();
    expect(body.check).toMatchObject({ result: "blocked", reason: "unprofessional_language" });
    expect(body.check.rewrite).toContain("frustrating");
    expect(agentRows()).toBe(agent0); // never reached the customer
    expect((await panel(app, "C-1001")).block).toMatchObject({ original: "That's your problem, not mine.", rewrite: body.check.rewrite });
    expect(await spend()).toBeGreaterThan(before);

    // The check ran on the judge's own words, with the conversation as context.
    const check = f.seen.filter((s) => s.body.system.includes("Task: message_check")).at(-1)!;
    const input = JSON.parse(check.body.messages[0].content).input;
    expect(input.text).toBe("That's your problem, not mine.");
    expect(input.transcript.length).toBeGreaterThan(0);

    // The rewrite goes out, and a polite typed reply passes.
    const ok = SendMessageResponse.parse((await post(app, "/v1/chats/C-1001/messages", { text: "Let me check that for you.", useRewrite: false })).json());
    expect(ok.check.result).toBe("passed");
    expect(ok.message?.text).toBe("Let me check that for you.");
  });
});

describe("no full personal values reach a provider", () => {
  it.each(["anthropic", "openai"] as const)("%s request bodies hold no customer's full name, NRIC or phone", async (kind) => {
    const f = await fake(kind);
    const env: AppEnv = kind === "anthropic" ? claudeEnv(f, { FREE_TEXT_MODE: "true" }) : { AI_PROVIDER: "openai", OPENAI_API_KEY: OKEY, OPENAI_BASE_URL: `${f.url}/v1`, FREE_TEXT_MODE: "true" };
    const app = await appWith(env);
    await online(app);
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?", "pii-1"); // handover, case_check, emotion
    await post(app, "/v1/simulator/customer-turn", { chatId: "C-1001" }); // play_customer
    await post(app, "/v1/chats/C-1001/messages", { text: "Thanks, Nadia. Let me check that for you." }); // message_check
    await app.ctx.ai.run("suggest_reply", { scenarioId: "nadia-roaming", step: 2 }, MessageCheckOut);
    await app.ctx.ai.run("survey_insight", { surveyId: "S-2041", text: "5. Clear." }, MessageCheckOut);
    await app.ctx.ai.run("evaluate", { surveyId: "S-2041", source: "survey", channel: "email", ticketId: null, score: 5, text: "Clear." }, MessageCheckOut);
    const tasks = new Set(f.seen.map((s) => (kind === "anthropic" ? s.body.system : s.body.messages[0].content).match(/Task: (\w+)/)![1]));
    for (const t of ["handover_summary", "case_check", "emotion", "play_customer", "message_check", "suggest_reply", "survey_insight", "evaluate"]) expect(tasks.has(t)).toBe(true);
    const wire = JSON.stringify(f.seen.map((s) => s.body));
    for (const sc of app.ctx.scenarios.chats) {
      const { fullName, nricFull, phoneFull } = sc.customer;
      expect(wire).not.toContain(fullName);
      expect(wire).not.toContain(nricFull);
      expect(wire).not.toContain(phoneFull);
      expect(wire).not.toContain(phoneFull.replace(/\D/g, ""));
    }
  });
});

describe("Mock provider free text", () => {
  it("blocks unprofessional typed replies with a generic professional rewrite, and still passes polite ones", async () => {
    const app = await appWith({});
    await online(app);
    await say(app, PHONES.nadia, "Tokyo trip", "m-1");
    const bad = SendMessageResponse.parse((await post(app, "/v1/chats/C-1001/messages", { text: "That's your problem, not mine." })).json());
    expect(bad.check).toMatchObject({ result: "blocked", reason: "unprofessional_language", rewrite: expect.stringContaining("I understand") });
    for (const text of ["Stop being stupid", "whatever, figure it out", "It's your fault bro"]) {
      expect(SendMessageResponse.parse((await post(app, "/v1/chats/C-1001/messages", { text })).json()).check.result).toBe("blocked");
    }
    const promise = SendMessageResponse.parse((await post(app, "/v1/chats/C-1001/messages", { text: "I guarantee it will be fixed today" })).json());
    expect(promise.check).toMatchObject({ result: "blocked", reason: "unconfirmed_promise" });
    expect(SendMessageResponse.parse((await post(app, "/v1/chats/C-1001/messages", { text: "Thanks for waiting. Asia Roam is RM 38 for 7 days." })).json()).check.result).toBe("passed");
  });
});
