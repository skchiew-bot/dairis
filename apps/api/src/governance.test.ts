import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ApiHealthReport, CORRELATION_HEADER, ChatList, SettingsHistory, Trace } from "@dairis/contracts";
import { schema } from "@dairis/db";
import type { App } from "./app.js";
import { bearerFor, makeTestApp, PHONES, waPayload, ANONYMOUS } from "./testing.js";
import { tick } from "./chats/scheduler.js";
import { writeAudit } from "./audit/index.js";
import { recordSettingChange } from "./audit/settings.js";
import { guardedSettingsRoutes } from "./auth/permissions.js";
import { AiService } from "./ai/service.js";
import { SYSTEM_PROMPTS } from "./ai/prompts.js";
import { EmotionOut, type AirisModel } from "./ai/types.js";
import { acceptCorrelationId, runWithCorrelation } from "./observability/correlation.js";
import { requestWindowOf, type RequestSample } from "./observability/requests.js";
import { percentile } from "./observability/report.js";

let app: App;
let n = 0;

beforeEach(async () => {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
});
afterEach(async () => {
  await app.close();
});

const NADIA = "C-1001";
const cid = (label: string) => `test-${label}-${++n}-0000`;
const withId = (id: string, headers: Record<string, string> = {}) => ({ ...headers, [CORRELATION_HEADER]: id });
const audits = () => app.ctx.db.select().from(schema.auditEvents).all();
const auditsOf = (id: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.correlationId, id)).all();
const usageOf = (id: string) => app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.correlationId, id)).all();
const online = (id = cid("online")) => app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" }, headers: withId(id) });
const say = async (phone: string, text: string, id = cid("say")) => {
  const r = await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(phone, text, `g-${++n}`), headers: withId(id) });
  await app.ctx.engine.settled();
  return r;
};
const sha10 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 10);

/** Nadia up to the verified state (first message, greeting reply, verify, three tokens), so a reveal is allowed. */
async function nadiaVerified() {
  await online();
  await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
  await say(PHONES.nadia, "Yes, I’m here.");
  await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/actions`, payload: { type: "verify_identity" } });
  await app.ctx.engine.settled();
  for (const t of ["[answer: date of birth]", "[answer: NRIC last 4]", "[answer: postcode]"]) await say(PHONES.nadia, t);
}

describe("correlation ids", () => {
  it("echoes a valid x-correlation-id on the response", async () => {
    const r = await app.inject({ url: "/health", headers: withId("web-1234abcd-ok") });
    expect(r.headers[CORRELATION_HEADER]).toBe("web-1234abcd-ok");
  });

  it("makes a cor-<uuid> when the request has none, and a different one each time", async () => {
    const a = (await app.inject("/v1/meta")).headers[CORRELATION_HEADER] as string;
    const b = (await app.inject("/v1/meta")).headers[CORRELATION_HEADER] as string;
    expect(a).toMatch(/^cor-[0-9a-f-]{36}$/);
    expect(b).toMatch(/^cor-[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
  });

  it("replaces an invalid id: too short, too long, odd characters or repeated", async () => {
    for (const bad of ["short", "x".repeat(81), "has space here", "semi;colon-1234", "<script>alert</script>"]) {
      const r = await app.inject({ url: "/health", headers: { [CORRELATION_HEADER]: bad } });
      expect(r.headers[CORRELATION_HEADER], bad).toMatch(/^cor-/);
    }
    expect(acceptCorrelationId(["web-aaaaaaaa", "web-bbbbbbbb"])).toMatch(/^cor-/);
    // A 404 and an error answer carry it too.
    expect((await app.inject({ url: "/v1/nowhere", headers: withId("web-404-check") })).headers[CORRELATION_HEADER]).toBe("web-404-check");
  });

  it("is stored on every audit row a request writes, including the engine's work under the chat lock and the AI calls it makes", async () => {
    const goOnline = cid("online");
    await online(goOnline);
    expect(auditsOf(goOnline).map((a) => a.action)).toContain("agent.status_changed");

    // The webhook assigns Nadia; Airis then runs the handover, case check and emotion (engine work) and greets her (Pulse Check, a timer).
    const hook = cid("webhook");
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", hook);
    const rows = auditsOf(hook);
    expect(rows.map((a) => a.action)).toEqual(expect.arrayContaining(["webhook.message_received", "airis.step_run", "ai.call"]));
    expect(rows.some((a) => a.target === NADIA)).toBe(true);
    const usage = usageOf(hook);
    expect(usage.length).toBeGreaterThanOrEqual(3);
    expect(usage.map((u) => u.task)).toEqual(expect.arrayContaining(["handover_summary", "case_check", "emotion"]));

    // An agent send runs under the chat's lock: its audit rows and its message check carry the send's id, and no other id leaks in.
    await say(PHONES.nadia, "Yes, I’m here.");
    const send = cid("send");
    const r = await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/messages`, payload: { text: "Asia Roam is RM 38 for 7 days with 5 GB of data." }, headers: withId(send) });
    await app.ctx.engine.settled();
    expect(r.statusCode).toBe(200);
    expect(r.headers[CORRELATION_HEADER]).toBe(send);
    expect(auditsOf(send).map((a) => a.action)).toEqual(expect.arrayContaining(["ai.call"]));
    expect(usageOf(send).map((u) => u.task)).toContain("message_check");
    // Every row written in this test has a correlation id.
    expect(audits().filter((a) => a.at >= rows[0].at && !a.correlationId)).toEqual([]);
  });

  it("gives each scheduler pass its own sys- id", async () => {
    await app.inject({ method: "PUT", url: "/v1/settings/chat-timing", payload: { remindersEnabled: true }, headers: await bearerFor(app) });
    await online();
    await say(PHONES.priya, "Hi, I want to compare Postpaid 69 and Postpaid 89.");
    const c = ChatList.parse((await app.inject("/v1/chats")).json()).chats.find((x) => x.id === "C-1004")!;
    expect(c.waitingOn).toBe("customer");
    const silence = Date.parse(c.waitingSince!);
    await tick(app.ctx, new Date(silence + 200_000));
    await tick(app.ctx, new Date(silence + 400_000));
    const sent = audits().filter((a) => a.action === "chat.reminder_sent");
    expect(sent).toHaveLength(2);
    for (const a of sent) expect(a.correlationId).toMatch(/^sys-[0-9a-f-]{36}$/);
    expect(sent[0].correlationId).not.toBe(sent[1].correlationId);
  });
});

describe("AI decision logging", () => {
  it("records the prompt version, the latency and the correlation id in ai_usage, and the prompt version in the ai.call audit row", async () => {
    await online();
    const hook = cid("webhook");
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", hook);
    const usage = usageOf(hook);
    const emotion = usage.find((u) => u.task === "emotion")!;
    // The Mock reports mock-<the first 10 hex characters of the SHA-256 of the task's prompt text>.
    expect(emotion.promptVersion).toBe(`mock-${sha10(SYSTEM_PROMPTS.emotion)}`);
    expect(usage.find((u) => u.task === "handover_summary")!.promptVersion).toBe(`mock-${sha10(SYSTEM_PROMPTS.handover_summary)}`);
    for (const u of usage) {
      expect(u.latencyMs).toBeGreaterThan(0);
      expect(u.promptVersion).toMatch(/^mock-[0-9a-f]{10}$/);
    }
    const call = auditsOf(hook).find((a) => a.action === "ai.call" && JSON.parse(a.payload!).task === "emotion")!;
    expect(JSON.parse(call.payload!)).toMatchObject({ task: "emotion", provider: "mock", promptVersion: emotion.promptVersion, latencyMs: emotion.latencyMs });
  });

  it("records a model call that throws as a failure, with the error class only, and still throws so the caller's fallback runs", async () => {
    const broken: AirisModel = { provider: "anthropic", model: "fake-broken-1", run: async () => { throw new TypeError("offline sk-test-should-not-leak and the prompt text"); } };
    app.ctx.ai = new AiService(app.ctx.db, { primary: broken, reference: broken }, 0.8);
    const id = cid("fail");
    await expect(runWithCorrelation(id, () => app.ctx.ai.run("emotion", { scenarioId: null, step: 0 }, EmotionOut, { chatId: NADIA }))).rejects.toThrow(TypeError);
    const [use] = usageOf(id);
    expect(use).toMatchObject({ task: "emotion", provider: "anthropic", model: "fake-broken-1", tokensIn: 0, costRm: 0, promptVersion: sha10(SYSTEM_PROMPTS.emotion) });
    expect(use.latencyMs).toBeGreaterThanOrEqual(0);
    const [row] = auditsOf(id);
    expect(JSON.parse(row.payload!)).toMatchObject({ task: "emotion", provider: "anthropic", error: "TypeError", route: "failed" });
    const everything = JSON.stringify([audits(), app.ctx.db.select().from(schema.aiUsage).all()]);
    expect(everything).not.toContain("sk-test-should-not-leak");
    expect(everything).not.toContain("the prompt text");
  });
});

describe("GET /v1/observability/api", () => {
  const NOW = Date.parse("2026-12-10T10:00:00.000Z");
  const sample = (o: Partial<RequestSample>): RequestSample => ({ at: NOW - 60_000, method: "GET", route: "/v1/chats/:id", status: 200, ms: 10, correlationId: null, actor: null, chatId: null, world: null, ...o });

  it("needs a signed-in session", async () => {
    expect((await app.inject({ url: "/v1/observability/api", headers: ANONYMOUS })).statusCode).toBe(401);
  });

  it("counts requests per route pattern with errors (500 and above), p50, p95 and max from the window", async () => {
    const w = requestWindowOf(app.ctx);
    w.setClock(() => NOW);
    w.clear();
    for (const ms of [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) w.record(sample({ ms, status: ms === 30 ? 404 : ms >= 90 ? 500 : 200 }));
    w.record(sample({ ms: 5000, at: NOW - 16 * 60_000 })); // outside the 15 minute window
    w.record(sample({ method: "POST", route: "/v1/chats/:id/messages", ms: 7 }));
    const r = await app.inject({ url: "/v1/observability/api", headers: await bearerFor(app, "chiew") });
    expect(r.statusCode).toBe(200);
    const report = ApiHealthReport.parse(r.json());
    expect(report.windowSec).toBe(900);
    expect(report.generatedAt).toBe(new Date(NOW).toISOString());
    expect(report.routes.find((x) => x.method === "GET" && x.route === "/v1/chats/:id")).toEqual({ method: "GET", route: "/v1/chats/:id", count: 10, errors: 2, p50Ms: 50, p95Ms: 100, maxMs: 100 });
    expect(report.routes.find((x) => x.method === "POST" && x.route === "/v1/chats/:id/messages")).toMatchObject({ count: 1, errors: 0, p50Ms: 7, p95Ms: 7, maxMs: 7 });
  });

  it("works out nearest-rank percentiles", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([4], 50)).toBe(4);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 95)).toBe(4);
  });

  it("keeps the route pattern, never the raw URL with an id or a query", async () => {
    const chiew = await bearerFor(app, "chiew");
    await app.inject({ url: `/v1/chats/${NADIA}?secret=900314-18-5126`, headers: chiew });
    await app.inject({ url: `/v1/chats/C-1002`, headers: chiew });
    await app.inject({ url: `/v1/nowhere/at/all`, headers: chiew });
    const report = ApiHealthReport.parse((await app.inject({ url: "/v1/observability/api", headers: chiew })).json());
    expect(report.routes.find((x) => x.route === "/v1/chats/:id" && x.method === "GET")!.count).toBe(2);
    expect(report.routes.find((x) => x.route === "(no route)")!.count).toBe(1);
    const text = JSON.stringify(report);
    for (const raw of [NADIA, "C-1002", "secret", "5126", "nowhere"]) expect(text).not.toContain(raw);
  });

  it("keeps to the session's world: a request naming a chat of the other world is left out", async () => {
    await online();
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?"); // creates Nadia's chat
    const w = requestWindowOf(app.ctx);
    w.setClock(() => NOW);
    w.clear();
    w.record(sample({ chatId: NADIA, ms: 11 })); // Nadia is a Simulator (telco) chat
    const live = app.ctx.sessions.create("chiew", "simulator", "ewallet");
    const asLive = ApiHealthReport.parse((await app.inject({ url: "/v1/observability/api", headers: { authorization: `Bearer ${live.token}` } })).json());
    expect(asLive.routes.find((x) => x.route === "/v1/chats/:id")).toBeUndefined();
    const asSim = ApiHealthReport.parse((await app.inject({ url: "/v1/observability/api", headers: await bearerFor(app, "chiew") })).json());
    expect(asSim.routes.find((x) => x.route === "/v1/chats/:id")).toMatchObject({ count: 1, p50Ms: 11 });
  });

  it("reports each AI task from ai_usage in the window: calls, failures, latency, tokens and cost", async () => {
    await online();
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    // One model call that throws and one real provider that timed out (its safe fallback, note timeout): both are failures.
    const live = app.ctx.ai;
    const broken: AirisModel = { provider: "anthropic", model: "fake-broken-1", run: async () => { throw new Error("down"); } };
    const timedOut: AirisModel = { provider: "openai", model: "fake-slow-1", run: async () => ({ output: { emotion: "Neutral" } as never, confidence: 0, model: "fake-slow-1", tokensIn: 0, tokensOut: 0, costRm: 0, latencyMs: 20000, note: "timeout" }) };
    app.ctx.ai = new AiService(app.ctx.db, { primary: broken, reference: broken }, 0.8);
    await expect(app.ctx.ai.run("emotion", { scenarioId: null, step: 0 }, EmotionOut, { chatId: NADIA })).rejects.toThrow();
    app.ctx.ai = new AiService(app.ctx.db, { primary: timedOut, reference: timedOut }, 0.8);
    await app.ctx.ai.run("emotion", { scenarioId: null, step: 0 }, EmotionOut, { chatId: NADIA });
    app.ctx.ai = live;

    const report = ApiHealthReport.parse((await app.inject({ url: "/v1/observability/api", headers: await bearerFor(app, "chiew") })).json());
    const mockEmotion = report.ai.find((a) => a.task === "emotion" && a.provider === "mock")!;
    expect(mockEmotion.calls).toBeGreaterThanOrEqual(1);
    expect(mockEmotion.failures).toBe(0);
    expect(mockEmotion.p50Ms).toBeGreaterThan(0);
    expect(mockEmotion.tokensIn).toBeGreaterThan(0);
    expect(report.ai.find((a) => a.task === "emotion" && a.provider === "anthropic")).toMatchObject({ calls: 1, failures: 1 });
    // The timed-out provider escalated to its reference (also timed out): two calls, two failures.
    expect(report.ai.find((a) => a.task === "emotion" && a.provider === "openai")).toMatchObject({ calls: 2, failures: 2, p50Ms: 20000 });
    // Seeded history (months ago) and the simulated monthly totals are not in the window.
    expect(report.ai.some((a) => a.provider === "simulated" || a.task === "monthly_volume")).toBe(false);
  });
});

describe("GET /v1/observability/trace/:correlationId", () => {
  it("needs a signed-in session and a valid id", async () => {
    expect((await app.inject({ url: "/v1/observability/trace/web-12345678", headers: ANONYMOUS })).statusCode).toBe(401);
    expect((await app.inject({ url: "/v1/observability/trace/bad%20id!", headers: await bearerFor(app, "chiew") })).statusCode).toBe(400);
  });

  it("returns everything one id caused, oldest first, and nothing from any other id", async () => {
    await online();
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await say(PHONES.nadia, "Yes, I’m here.");
    const send = cid("send");
    await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/messages`, payload: { text: "Asia Roam is RM 38 for 7 days with 5 GB of data." }, headers: withId(send) });
    await app.ctx.engine.settled();
    const trace = Trace.parse((await app.inject({ url: `/v1/observability/trace/${send}`, headers: await bearerFor(app, "chiew") })).json());
    expect(trace.correlationId).toBe(send);
    const sources = new Set(trace.items.map((i) => i.source));
    expect(sources).toEqual(new Set(["request", "audit", "ai_usage"]));
    expect(trace.items[0]).toMatchObject({ source: "request", action: "POST /v1/chats/:id/messages", target: NADIA, summary: "Request answered with status 200" });
    const ats = trace.items.map((i) => i.at);
    expect([...ats].sort()).toEqual(ats);
    expect(trace.items.filter((i) => i.source === "audit")).toHaveLength(auditsOf(send).length);
    expect(trace.items.filter((i) => i.source === "ai_usage")).toHaveLength(usageOf(send).length);
    const check = trace.items.find((i) => i.source === "ai_usage" && i.action === "message_check")!;
    expect(check.summary).toMatch(/^Message check on mock \(mock-airis-1\) · \d+ tokens in, \d+ out · prompt mock-[0-9a-f]{10}$/);
    expect(check.latencyMs).toBeGreaterThan(0);
    for (const i of trace.items) expect(i.summary[0]).toBe(i.summary[0].toUpperCase());
  });

  it("never shows a revealed value, a typed draft or a full personal value in a summary", async () => {
    await nadiaVerified();
    const reveal = cid("reveal");
    const r = await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/reveal`, payload: { field: "nric" }, headers: withId(reveal, await bearerFor(app, "chiew")) });
    expect(r.statusCode).toBe(200);
    const value = (r.json() as { value: string }).value;
    expect(value).toMatch(/\d{6}-\d{2}-\d{4}/);
    // A careless row in the same request: the summary keeps only safe fields, so the value and the text never show.
    runWithCorrelation(reveal, () => writeAudit(app.ctx.db, { actor: "chiew", action: "chat.note_saved", target: NADIA, payload: { field: "nric", value, text: "my private draft words", rewrite: "another text" } }));
    const trace = Trace.parse((await app.inject({ url: `/v1/observability/trace/${reveal}`, headers: await bearerFor(app, "chiew") })).json());
    expect(trace.items.find((i) => i.action === "chat.field_revealed")!.summary).toContain("field nric");
    const text = JSON.stringify(trace);
    expect(text).not.toContain(value);
    expect(text).not.toContain(value.slice(-4));
    expect(text).not.toContain("my private draft words");
    expect(text).not.toContain("another text");
  });

  it("keeps to the session's world: rows naming a chat of the other world are left out", async () => {
    await online();
    const hook = cid("webhook");
    await say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", hook);
    const sim = Trace.parse((await app.inject({ url: `/v1/observability/trace/${hook}`, headers: await bearerFor(app, "chiew") })).json());
    expect(sim.items.some((i) => i.target === NADIA)).toBe(true);
    const live = app.ctx.sessions.create("chiew", "simulator", "ewallet");
    const asLive = Trace.parse((await app.inject({ url: `/v1/observability/trace/${hook}`, headers: { authorization: `Bearer ${live.token}` } })).json());
    expect(asLive.items.some((i) => i.target === NADIA)).toBe(false);
    expect(asLive.items.length).toBeLessThan(sim.items.length);
  });
});

describe("role-based access: requirePermission", () => {
  it("answers 401 without a session, 403 with a sentence-case message and an access.denied row for an agent, and lets the Team Lead in", async () => {
    const url = "/v1/settings/chat-timing";
    expect((await app.inject({ method: "PUT", url, payload: { agentWaitAlertMin: 1 }, headers: ANONYMOUS })).statusCode).toBe(401);
    const chiew = await app.inject({ method: "PUT", url, payload: { agentWaitAlertMin: 1 }, headers: await bearerFor(app, "chiew") });
    expect(chiew.statusCode).toBe(403);
    expect(chiew.json()).toEqual({ error: "Only a Team Lead can change settings" });
    expect(audits().filter((a) => a.action === "access.denied").map((a) => ({ actor: a.actor, ...JSON.parse(a.payload!) }))).toEqual([{ actor: "chiew", permission: "settings.manage", method: "PUT", route: url }]);
    const rina = await app.inject({ method: "PUT", url, payload: { agentWaitAlertMin: 1 }, headers: await bearerFor(app, "rina") });
    expect(rina.statusCode).toBe(200);
    expect(rina.json().agentWaitAlertMin).toBe(1);
  });

  it("refuses every settings route that changes a value to an agent, and to no session, before reading the body", async () => {
    const routes = guardedSettingsRoutes(app.ctx);
    expect(routes).toEqual(expect.arrayContaining([{ method: "PUT", url: "/v1/settings" }, { method: "PUT", url: "/v1/settings/chat-timing" }, { method: "PUT", url: "/v1/settings/reply-consolidation" }]));
    const chiew = await bearerFor(app, "chiew");
    const before = JSON.stringify(app.ctx.db.select().from(schema.settings).all());
    for (const r of routes) {
      const url = r.url.replace(/:(\w+)/g, "x");
      expect((await app.inject({ method: r.method as "PUT", url, payload: { anything: "at all" }, headers: chiew })).statusCode, `${r.method} ${url}`).toBe(403);
      expect((await app.inject({ method: r.method as "PUT", url, payload: {}, headers: ANONYMOUS })).statusCode, `${r.method} ${url}`).toBe(401);
    }
    expect(JSON.stringify(app.ctx.db.select().from(schema.settings).all())).toBe(before);
    expect(audits().filter((a) => a.action === "settings.updated")).toHaveLength(0);
  });

  it("still lets anyone read the settings", async () => {
    for (const url of ["/v1/settings", "/v1/settings/chat-timing", "/v1/settings/reply-consolidation"]) expect((await app.inject(url)).statusCode, url).toBe(200);
  });
});

describe("configuration management", () => {
  it("audits each change as settings.updated { area, before, after } and lists them newest first in GET /v1/settings/history", async () => {
    const rina = await bearerFor(app);
    const timing = cid("timing");
    await app.inject({ method: "PUT", url: "/v1/settings/chat-timing", payload: { agentWaitAlertMin: 1 }, headers: withId(timing, rina) });
    await app.inject({ method: "PUT", url: "/v1/settings", payload: { turnArrowsAnimated: false }, headers: rina });
    await app.inject({ method: "PUT", url: "/v1/settings/reply-consolidation", payload: { holdSeconds: 15 }, headers: rina });

    expect((await app.inject({ url: "/v1/settings/history", headers: ANONYMOUS })).statusCode).toBe(401);
    const history = SettingsHistory.parse((await app.inject({ url: "/v1/settings/history", headers: await bearerFor(app, "chiew") })).json());
    expect(history.changes.map((c) => [c.area, c.before, c.after, c.actor])).toEqual([
      ["reply-consolidation", { holdSeconds: 10 }, { holdSeconds: 15 }, "rina"],
      ["display", { turnArrowsAnimated: true }, { turnArrowsAnimated: false }, "rina"],
      ["chat-timing", { agentWaitAlertMin: 2 }, { agentWaitAlertMin: 1 }, "rina"],
    ]);
    expect(history.changes[2].correlationId).toBe(timing);
    expect(history.changes[0].actorName).toBe("Rina K.");
  });

  it("keeps at most 100 changes, never a secret, and reads rows written before the change of shape", async () => {
    for (let i = 0; i < 104; i++) recordSettingChange(app.ctx, { actor: "rina", area: "chat-timing", key: "agentWaitAlertMin", before: i, after: i + 1 });
    recordSettingChange(app.ctx, { actor: "rina", area: "test", key: "provider", before: { apiKey: "sk-abc", name: "a" }, after: { apiKey: "sk-def", name: "b" } });
    writeAudit(app.ctx.db, { actor: "admin", action: "settings.updated", target: "chatTiming.reminderCount", payload: { from: 2, to: 3 } });
    const history = SettingsHistory.parse((await app.inject({ url: "/v1/settings/history", headers: await bearerFor(app) })).json());
    expect(history.changes).toHaveLength(100);
    expect(history.changes[0]).toMatchObject({ area: "chat-timing", before: { reminderCount: 2 }, after: { reminderCount: 3 }, actor: "admin" });
    expect(history.changes[1]).toMatchObject({ area: "test", before: { provider: { name: "a" } }, after: { provider: { name: "b" } } });
    expect(JSON.stringify(history)).not.toContain("sk-");
  });
});
