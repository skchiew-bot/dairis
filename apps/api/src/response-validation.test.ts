import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { CheckDraftResponse, SendMessageResponse, VALIDATION_DEFAULTS, ValidationGovernance } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { loadScenarios } from "@dairis/scenarios";
import { makeTestApp, PHONES, waPayload, ANONYMOUS } from "./testing.js";
import { signIn } from "./gold.helpers.js";
import type { App } from "./app.js";
import type { AppEnv } from "./context.js";

/** Contextual response validation through the API (docs/behavioral-intelligence.md 5.6): governance, the decision log, check parity, providers. */
const ID = "C-1001";
const FILE = loadScenarios().validation;
const apps: App[] = [];
const servers: Server[] = [];
let n = 0;

afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

async function boot(env: AppEnv = {}) {
  const app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, AI_RETRY_DELAY_MS: 0, ...env });
  apps.push(app);
  await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" } });
  await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", `rv-${++n}`) });
  await app.ctx.engine.settled();
  return app;
}
const send = async (app: App, body: Record<string, unknown>) => {
  const r = await app.inject({ method: "POST", url: `/v1/chats/${ID}/messages`, payload: body });
  expect(r.statusCode).toBe(200);
  return SendMessageResponse.parse(r.json());
};
const check = async (app: App, text: string) => CheckDraftResponse.parse((await app.inject({ method: "POST", url: `/v1/chats/${ID}/messages/check`, payload: { text } })).json());
const audits = (app: App, action: string) => app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === action);
const agentTexts = (app: App) => app.ctx.db.select().from(schema.messages).where(and(eq(schema.messages.chatId, ID), eq(schema.messages.sender, "agent"))).all().map((m) => m.text);
const criterion = (v: { criteria: Array<{ criterion: string }> } | null, c: string) => v!.criteria.find((x) => x.criterion === c) as Record<string, unknown> | undefined;
async function setActions(app: App, actions: Record<string, string>) {
  const rina = await signIn(app, "rina");
  return app.inject({ method: "PUT", url: "/v1/settings/validation", headers: { authorization: `Bearer ${rina.token}` }, payload: { actions } });
}

describe("governance actions", () => {
  it("block: not sent, today's block with a rewrite; the rewrite drops the survey ask and goes out with Use Rewrite", async () => {
    const app = await boot();
    const r = await send(app, { text: "Asia Roam is RM 38 for 7 days. Please rate us 5 stars!" });
    expect(r.message).toBeNull();
    expect(r.check).toEqual({ result: "blocked", reason: "survey_solicitation", rewrite: "Asia Roam is RM 38 for 7 days." });
    expect(r.validation).toMatchObject({ verdict: "block", rewrite: "Asia Roam is RM 38 for 7 days.", ruleVersion: FILE.rule.version, provider: "mock", promptVersion: null });
    expect(criterion(r.validation, "survey_solicitation")).toMatchObject({ outcome: "flag", action: "block", source: "rule", label: "Survey Solicitation", evidence: "rate us 5" });
    expect(agentTexts(app)).toEqual([]);
    expect(audits(app, "chat.message_blocked")).toHaveLength(1);
    const used = await send(app, { text: "Asia Roam is RM 38 for 7 days. Please rate us 5 stars!", useRewrite: true });
    expect(used.message?.text).toBe("Asia Roam is RM 38 for 7 days.");
  });

  it("block: a sensitive-data ask the Mock does not judge is blocked by the compliance rule, with the YAML rewrite", async () => {
    const app = await boot();
    const r = await send(app, { text: "Please type your full NRIC here so I can check the roaming add-on." });
    expect(r.check).toMatchObject({ result: "blocked", reason: "sensitive_data", rewrite: FILE.rewrites.compliance });
    expect(criterion(r.validation, "compliance")).toMatchObject({ outcome: "flag", source: "rule", reason: FILE.criteria.compliance.reasons.sensitive });
  });

  it("today's Mock blocks keep their reason and rewrite", async () => {
    const app = await boot();
    const rude = await send(app, { text: "Stop being stupid" });
    expect(rude.check).toMatchObject({ result: "blocked", reason: "unprofessional_language" });
    expect(criterion(rude.validation, "professionalism")).toMatchObject({ outcome: "flag", source: "rule" });
    const promise = await send(app, { text: "I guarantee it will be fixed today" });
    expect(promise.check).toMatchObject({ result: "blocked", reason: "unconfirmed_promise" });
  });

  it("warn: not sent until the agent acknowledges; the acknowledgement is audited with the validation id", async () => {
    const app = await boot();
    const text = "Asia Roam is RM 40 for 7 days with 5 GB of data.";
    const warned = await send(app, { text });
    expect(warned.message).toBeNull();
    expect(warned.check).toEqual({ result: "passed" });
    expect(warned.validation).toMatchObject({ verdict: "warn", rewrite: null });
    expect(criterion(warned.validation, "accuracy")).toMatchObject({ outcome: "flag", action: "warn", evidence: "RM 40" });
    expect(agentTexts(app)).toEqual([]);
    expect(audits(app, "chat.validation_acknowledged")).toHaveLength(0);
    const sent = await send(app, { text, acknowledgeWarnings: true });
    expect(sent.message?.text).toBe(text);
    const ack = audits(app, "chat.validation_acknowledged");
    expect(ack).toHaveLength(1);
    expect(JSON.parse(ack[0].payload!)).toEqual({ validationId: sent.validation!.validationId, criteria: ["accuracy"] });
    // acknowledgeWarnings never overrides a block.
    const blocked = await send(app, { text: "Please rate us 5 stars!", acknowledgeWarnings: true });
    expect(blocked.message).toBeNull();
  });

  it("guide: sent, and the guidance comes back with the message", async () => {
    const app = await boot();
    const r = await send(app, { text: "Asia Roam is RM 38 for 7 days." });
    expect(r.message?.text).toBe("Asia Roam is RM 38 for 7 days.");
    expect(r.validation?.verdict).toBe("guide");
    // The customer asked whether their data will work: the reply does not say yet.
    expect(criterion(r.validation, "completeness")).toMatchObject({ outcome: "flag", action: "guide", evidence: "I’m going to Tokyo next week, will my data work?" });
  });

  it("off: the criterion is not shown and does not count; the decision log still lists it", async () => {
    const app = await boot();
    expect((await setActions(app, { accuracy: "off" })).statusCode).toBe(200);
    const text = "Asia Roam is RM 40 for 7 days with 5 GB of data.";
    const r = await send(app, { text });
    expect(r.message?.text).toBe(text);
    expect(criterion(r.validation, "accuracy")).toBeUndefined();
    const log = JSON.parse(audits(app, "chat.response_validated").at(-1)!.payload!);
    expect(log.criteria.find((c: { criterion: string }) => c.criterion === "accuracy")).toMatchObject({ outcome: "flag", action: "off" });
  });
});

describe("the decision log and the draft check", () => {
  it("every validation writes chat.response_validated; validationId is its audit id; no draft text beyond 80-character evidence", async () => {
    const app = await boot();
    const text = "Please send your full NRIC 900101-19-1234 and rate us 5 stars, then I will check the Asia Roam price for Tokyo next week.";
    const r = await send(app, { text });
    const rows = audits(app, "chat.response_validated");
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(r.validation!.validationId);
    expect(rows[0].target).toBe(ID);
    const p = JSON.parse(rows[0].payload!);
    expect(Object.keys(p).sort()).toEqual(["cacheHit", "criteria", "length", "model", "promptVersion", "provider", "ruleSet", "ruleVersion", "stage", "verdict"]);
    expect(p).toMatchObject({ stage: "send", verdict: "block", ruleVersion: 1, ruleSet: "response_validation", provider: "mock", promptVersion: null, length: text.length });
    expect(p.criteria).toHaveLength(9);
    for (const c of p.criteria) {
      expect(Object.keys(c).filter((k) => k !== "evidence").sort()).toEqual(["action", "criterion", "outcome", "source"]);
      if (c.evidence) expect(c.evidence.length).toBeLessThanOrEqual(80);
    }
    expect(rows[0].payload).not.toContain("900101");
    expect(rows[0].payload).not.toContain(text.slice(0, 60));
    expect(p.criteria.find((c: { criterion: string }) => c.criterion === "compliance").evidence).toBe("Full NRIC");
  });

  it("with Mock, criteria no rule decides are not assessed (never a pass), with a note", async () => {
    const app = await boot();
    // No figure to compare and no answer to the customer's question: accuracy and resolution are left to a model.
    const r = await check(app, "Asia Roam suits your trip.");
    for (const c of ["accuracy", "resolution_contribution"]) expect(criterion(r.validation, c)).toMatchObject({ outcome: "not_assessed", reason: FILE.notAssessed.noModel });
    expect(criterion(r.validation, "relevance")).toMatchObject({ outcome: "pass", source: "rule" });
    expect(r.validation).toMatchObject({ provider: "mock", model: expect.any(String), promptVersion: null });
  });

  it("POST /messages/check returns the same validation that sending runs (stage check, then send)", async () => {
    const app = await boot();
    for (const text of ["Asia Roam is RM 40 for 7 days.", "Asia Roam is RM 38 for 7 days with 5 GB of data, so your data will work in Tokyo.", "Please rate us 5 stars!"]) {
      const drafted = await check(app, text);
      const sent = await send(app, { text, acknowledgeWarnings: false });
      const shape = (v: typeof drafted.validation) => ({ verdict: v!.verdict, rewrite: v!.rewrite, criteria: v!.criteria.map((c) => [c.criterion, c.outcome, c.action, c.source]) });
      expect(shape(drafted.validation)).toEqual(shape(sent.validation));
      expect(drafted.check).toEqual(sent.check);
      if (sent.message) break; // sent: the next draft would be checked against a different conversation
    }
    expect(audits(app, "chat.response_validated").map((a) => JSON.parse(a.payload!).stage)).toEqual(["check", "send", "check", "send"]);
  });
});

describe("GET and PUT /v1/settings/validation", () => {
  it("returns the defaults, needs settings.manage to change, validates and audits before and after", async () => {
    const app = await makeTestApp();
    apps.push(app);
    expect(ValidationGovernance.parse((await app.inject("/v1/settings/validation")).json())).toEqual(VALIDATION_DEFAULTS);
    expect((await app.inject({ method: "PUT", url: "/v1/settings/validation", payload: { actions: { relevance: "off" } }, headers: ANONYMOUS })).statusCode).toBe(401);
    const chiew = await signIn(app, "chiew");
    const denied = await app.inject({ method: "PUT", url: "/v1/settings/validation", headers: { authorization: `Bearer ${chiew.token}` }, payload: { actions: { relevance: "off" } } });
    expect(denied.statusCode).toBe(403);
    expect(audits(app, "settings.updated")).toHaveLength(0);
    expect((await setActions(app, { relevance: "nope" })).statusCode).toBe(400);
    expect((await setActions(app, { tone: "warn" })).statusCode).toBe(400);
    const ok = await setActions(app, { relevance: "off", completeness: "warn" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().actions).toMatchObject({ relevance: "off", completeness: "warn", accuracy: "warn" });
    const rows = audits(app, "settings.updated");
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe("rina");
    const p = JSON.parse(rows[0].payload!);
    expect(p).toMatchObject({ area: "validation", changed: ["relevance", "completeness"], before: VALIDATION_DEFAULTS, after: { actions: { ...VALIDATION_DEFAULTS.actions, relevance: "off", completeness: "warn" } } });
    // The same values again change nothing and write nothing.
    await setActions(app, { relevance: "off" });
    expect(audits(app, "settings.updated")).toHaveLength(1);
  });
});

// ---------- a real provider (a fake Anthropic server; no network, no real key) ----------

const KEY = "sk-ant-FAKE-KEY-validation-000";
/** message_check flags relevance when the draft talks about the weather; every other criterion is assessed and passes. */
function cannedCheck(input: { text?: string }) {
  const weather = /weather/i.test(input.text ?? "");
  const flag = (on: boolean, reason = "", evidence = "") => ({ flag: on, reason: on ? reason : "", evidence: on ? evidence : "" });
  return {
    result: "passed",
    reason: "",
    rewrite: "",
    criteria: {
      relevance: flag(weather, "The customer asked about roaming, not the weather.", "the weather"),
      completeness: flag(false),
      accuracy: flag(false),
      survey_solicitation: flag(false),
      resolution_contribution: flag(false),
    },
  };
}
async function fakeClaude(failCheck = false) {
  const seen: Array<{ task: string; input: Record<string, unknown> }> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const user = JSON.parse(body.messages[0].content) as { task: string; input: Record<string, unknown> };
      seen.push(user);
      if (failCheck && user.task === "message_check") {
        res.writeHead(503, { "content-type": "application/json", "retry-after": "0" });
        return res.end("{}");
      }
      const output =
        user.task === "message_check" ? cannedCheck(user.input)
        : user.task === "emotion" ? { emotion: "Concerned" }
        : user.task === "handover_summary" ? { path: "Language › Main menu", summary: "Roaming question", intent: "roaming_activation", language: "English" }
        : user.task === "case_check" ? { action: "new", linkedTicket: "", reasons: ["No open case"], confidence: 0.9, verdict: "New Case", tone: "ok" }
        : user.task === "abuse_detect" ? { abusive: false, severity: "none" }
        : user.task === "suggest_reply" ? { reply: "Happy to help with roaming." }
        : {};
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify({ output, confidence: 0.93 }) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 50 } }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe("with a real provider", () => {
  it("merges the model's per-criterion flags with the rules; a rule flag is never cleared; the facts go to the model", async () => {
    const f = await fakeClaude();
    const app = await boot({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: f.url, FREE_TEXT_MODE: "true" });
    const weather = await send(app, { text: "The weather in Tokyo is lovely this week." });
    expect(weather.message).toBeNull();
    expect(weather.validation).toMatchObject({ verdict: "warn", provider: "anthropic", model: expect.any(String), promptVersion: expect.stringMatching(/^[0-9a-f]{10}$/) });
    expect(criterion(weather.validation, "relevance")).toMatchObject({ outcome: "flag", source: "model", reason: "The customer asked about roaming, not the weather.", evidence: "the weather" });
    // No figure for the accuracy rule; the model assessed it and found nothing: a pass from the model, not "not assessed".
    expect(criterion(weather.validation, "accuracy")).toMatchObject({ outcome: "pass", source: "model" });
    // The model passes accuracy, the rule flags RM 40: the rule wins.
    const wrong = await send(app, { text: "Asia Roam is RM 40 for 7 days with 5 GB of data." });
    expect(criterion(wrong.validation, "accuracy")).toMatchObject({ outcome: "flag", source: "rule", evidence: "RM 40" });
    const input = f.seen.filter((s) => s.task === "message_check").at(-1)!.input;
    expect(input.facts).toEqual(expect.arrayContaining(["Asia Roam 7D is RM 38 for 7 days with 5 GB of data."]));
    expect(JSON.stringify(input)).not.toContain(KEY);
    const log = JSON.parse(audits(app, "chat.response_validated").at(-1)!.payload!);
    expect(log).toMatchObject({ provider: "anthropic", promptVersion: wrong.validation!.promptVersion, model: wrong.validation!.model });
  });

  it("a failed model check falls back to the rules: rule decisions stand and the model's criteria are not assessed, with a note", async () => {
    const f = await fakeClaude(true);
    const app = await boot({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: f.url, FREE_TEXT_MODE: "true" });
    const ok = await send(app, { text: "Asia Roam suits your trip." });
    expect(ok.message).not.toBeNull();
    for (const c of ["accuracy", "resolution_contribution"]) expect(criterion(ok.validation, c)).toMatchObject({ outcome: "not_assessed", reason: FILE.notAssessed.unavailable, source: "rule" });
    expect(criterion(ok.validation, "unauthorized_commitment")).toMatchObject({ outcome: "pass", source: "rule" });
    const promise = await send(app, { text: "I guarantee you won’t pay anything extra." });
    expect(promise.check).toMatchObject({ result: "blocked", reason: "unconfirmed_promise" });
  });
});
