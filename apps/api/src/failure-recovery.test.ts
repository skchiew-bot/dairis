import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { BurstSettlingError, ChatDetail, SendMessageResponse, SendPausedError, WebhookResponse, type Event } from "@dairis/contracts";
import { openDb, schema } from "@dairis/db";
import { loadScenarios } from "@dairis/scenarios";
import type { App } from "./app.js";
import type { AppEnv } from "./context.js";
import { SYSTEM_PROMPTS } from "./ai/prompts.js";
import { MODEL_CRITERIA, type AirisModel } from "./ai/types.js";
import { AiService } from "./ai/service.js";
import { bearerFor, freshDb, makeTestApp, PHONES, waPayload, ANONYMOUS } from "./testing.js";

/** Failure and recovery: the model down, duplicate deliveries, a restart, the event stream dropping, unknown routes and errors, refused sends. */

beforeAll(() => {
  freshDb();
}, 120_000);

const NADIA = "C-1001";
const VALIDATION = loadScenarios().validation;
let seq = 0;
const apps: App[] = [];
const servers: Server[] = [];
const cleanups: Array<() => void> = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  for (const c of cleanups.splice(0)) c();
});
async function boot(env: AppEnv = {}) {
  const app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, AI_RETRY_DELAY_MS: 0, ...env });
  apps.push(app);
  return app;
}
const post = (app: App, url: string, payload?: unknown, headers: Record<string, string> = {}) => app.inject({ method: "POST", url, payload: payload as object, headers });
const say = async (app: App, phone: string, text: string, id = `fr-${++seq}`) => {
  const r = await post(app, "/v1/channels/whatsapp/webhook", waPayload(phone, text, id));
  await app.ctx.engine.settled();
  return r;
};
const rows = (app: App) => ({
  messages: app.ctx.db.select().from(schema.messages).all(),
  audits: app.ctx.db.select().from(schema.auditEvents).all(),
  usage: app.ctx.db.select().from(schema.aiUsage).all(),
});
const auditsOf = (app: App, action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const agentMessages = (app: App, chatId = NADIA) => app.ctx.db.select().from(schema.messages).where(and(eq(schema.messages.chatId, chatId), eq(schema.messages.sender, "agent"))).all();

// ---------------------------------------------------------------------------------------------------------------------------------
// The model provider fails: a timeout, or HTTP 500
// ---------------------------------------------------------------------------------------------------------------------------------

describe("the model provider fails", () => {
  const KEY = "sk-ant-test-FAILKEY-777";
  const LEAK = "upstream exploded while handling";

  /** A fake Anthropic API that never answers well: every call hangs (timeout) or answers HTTP 500 with a body that echoes the key. */
  async function brokenProvider(mode: "timeout" | "http_500") {
    let calls = 0;
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      req.resume();
      req.on("end", () => {
        calls++;
        if (mode === "timeout") return; // never answers; the API's own timeout gives up
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: `${LEAK} for key ${KEY}` } }));
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls: () => calls };
  }

  /** Nadia's chat with every model call failing. The chat still opens: each task falls back to its safe answer. */
  async function nadiaWithBrokenModel(mode: "timeout" | "http_500") {
    const provider = await brokenProvider(mode);
    const app = await boot({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: provider.url, AI_TIMEOUT_MS: 150 });
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    expect((await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?")).statusCode).toBe(200);
    expect(provider.calls()).toBeGreaterThan(0);
    return { app, provider };
  }
  const send = async (app: App, text: string) => {
    const r = await post(app, `/v1/chats/${NADIA}/messages`, { text });
    expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
    return SendMessageResponse.parse(r.json());
  };
  const criterion = (v: { criteria: Array<{ criterion: string }> } | null | undefined, c: string) => v!.criteria.find((x) => x.criterion === c) as { outcome: string; source: string; reason?: string; action?: string } | undefined;
  const setAccuracy = async (app: App, action: "warn" | "block" | "guide") => {
    const r = await app.inject({ method: "PUT", url: "/v1/settings/validation", payload: { actions: { accuracy: action } }, headers: await bearerFor(app, "rina") });
    expect(r.statusCode).toBe(200);
  };

  it("a model client that throws (not a provider's own safe answer): the send still goes through the rules, never a 500", async () => {
    const app = await boot();
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    const broken: AirisModel = { provider: "anthropic", model: "fake-broken-1", run: async () => { throw new TypeError(`offline ${KEY} and the prompt text`); } };
    app.ctx.ai = new AiService(app.ctx.db, { primary: broken, reference: broken }, 0.8);
    const ok = await post(app, `/v1/chats/${NADIA}/messages`, { text: "Asia Roam suits your trip." });
    expect(ok.statusCode, ok.body.slice(0, 200)).toBe(200);
    const sent = SendMessageResponse.parse(ok.json());
    expect(sent.message).not.toBeNull();
    for (const c of ["accuracy", "resolution_contribution"]) expect(criterion(sent.validation, c)).toMatchObject({ outcome: "not_assessed", reason: VALIDATION.notAssessed.unavailable });
    expect(sent.validation!.criteria.filter((c) => c.source === "model")).toEqual([]);
    const survey = SendMessageResponse.parse((await post(app, `/v1/chats/${NADIA}/messages`, { text: "Please rate us 5 stars!" })).json());
    expect(survey).toMatchObject({ message: null, check: { result: "blocked", reason: "survey_solicitation" } });
    // The failed call is metered with its error class only.
    const failed = auditsOf(app, "ai.call").map((a) => JSON.parse(a.payload!) as Record<string, unknown>).filter((p) => p.task === "message_check" && p.model === "fake-broken-1");
    expect(failed.length).toBeGreaterThan(0);
    for (const p of failed) expect(p).toMatchObject({ error: "TypeError", route: "failed" });
    expect(JSON.stringify(rows(app))).not.toContain(KEY);
    expect(JSON.stringify(rows(app))).not.toContain("the prompt text");
  });

  for (const mode of ["timeout", "http_500"] as const) {
    describe(mode, () => {
      it("the rules still validate the reply; criteria that needed the model are not assessed, never a pass", async () => {
        const { app } = await nadiaWithBrokenModel(mode);
        const ok = await send(app, "Asia Roam suits your trip.");
        expect(ok.message).not.toBeNull();
        const v = ok.validation!;
        expect(v.criteria.length).toBeGreaterThan(5);
        // The model never answered, so no criterion says it came from the model.
        expect(v.criteria.filter((c) => c.source === "model")).toEqual([]);
        for (const c of ["accuracy", "resolution_contribution"]) expect(criterion(v, c)).toMatchObject({ outcome: "not_assessed", reason: VALIDATION.notAssessed.unavailable });
        // Every criterion the model would judge is either decided by a rule or not assessed: none passes without a rule behind it.
        for (const c of v.criteria.filter((x) => (MODEL_CRITERIA as readonly string[]).includes(x.criterion))) expect(c.outcome === "not_assessed" || c.source === "rule", c.criterion).toBe(true);
        // A rule flag still stands with the model down: RM 40 is not the price on file.
        const wrong = await send(app, "Asia Roam is RM 40 for 7 days with 5 GB of data.");
        expect(criterion(wrong.validation, "accuracy")).toMatchObject({ outcome: "flag", source: "rule" });
        // And the compliance rule still blocks a survey ask.
        const survey = await send(app, "Asia Roam is RM 38 for 7 days. Please rate us 5 stars!");
        expect(survey.message).toBeNull();
        expect(survey.check).toMatchObject({ result: "blocked", reason: "survey_solicitation" });
      }, 30_000);

      it("the send outcome follows governance: warn holds it, block stops it, guide sends it", async () => {
        const { app } = await nadiaWithBrokenModel(mode);
        const text = "Asia Roam is RM 40 for 7 days with 5 GB of data.";
        const sentBefore = agentMessages(app).length;
        await setAccuracy(app, "warn");
        const warned = await send(app, text);
        expect(warned).toMatchObject({ message: null, validation: { verdict: "warn" } });
        await setAccuracy(app, "block");
        const blocked = await send(app, text);
        expect(blocked).toMatchObject({ message: null, validation: { verdict: "block" } });
        expect(agentMessages(app)).toHaveLength(sentBefore);
        await setAccuracy(app, "guide");
        const guided = await send(app, text);
        expect(guided.validation).toMatchObject({ verdict: "guide" });
        expect(guided.message?.text).toBe(text);
        expect(agentMessages(app)).toHaveLength(sentBefore + 1);
      }, 30_000);

      it(`ai_usage and the ai.call audit keep only the code "${mode}": no message, key or prompt`, async () => {
        const { app } = await nadiaWithBrokenModel(mode);
        const draft = "Asia Roam is RM 40 for 7 days with 5 GB of data.";
        await send(app, draft);
        const checks = app.ctx.db.select().from(schema.aiUsage).where(and(eq(schema.aiUsage.chatId, NADIA), eq(schema.aiUsage.task, "message_check"))).all();
        // The main model and its reference were both tried, and both failed.
        expect(checks.length).toBeGreaterThanOrEqual(2);
        for (const u of checks) expect(u).toMatchObject({ provider: "anthropic", tokensIn: 0, tokensOut: 0, costRm: 0, cacheHit: false });
        const calls = auditsOf(app, "ai.call").map((a) => JSON.parse(a.payload!) as Record<string, unknown>).filter((p) => p.task === "message_check");
        expect(calls.length).toBe(checks.length);
        for (const p of calls) {
          expect(p).toMatchObject({ provider: "anthropic", tokensIn: 0, costRm: 0, note: mode, error: mode, confidence: 0 });
          expect(Object.keys(p).sort()).toEqual(["confidence", "costRm", "error", "latencyMs", "model", "note", "promptVersion", "provider", "route", "task", "tokensIn", "tokensOut"].sort());
        }
        const stored = JSON.stringify([app.ctx.db.select().from(schema.aiUsage).all(), app.ctx.db.select().from(schema.auditEvents).all()]);
        for (const secret of [KEY, "FAILKEY", LEAK, SYSTEM_PROMPTS.message_check.slice(0, 60), "5 GB of data."]) expect(stored.includes(secret), secret).toBe(false);
        // Nor does any API answer say it.
        for (const url of [`/v1/chats/${NADIA}`, `/v1/chats/${NADIA}/audit`, "/v1/meta"]) expect((await app.inject({ url, headers: await bearerFor(app, "chiew") })).body).not.toContain("FAILKEY");
      }, 30_000);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Duplicate delivery
// ---------------------------------------------------------------------------------------------------------------------------------

describe("duplicate delivery: the same channel message id twice makes one message", () => {
  const ARJUN_EMAIL = "arjun.menon@example.com";
  const CHANNELS = {
    whatsapp: { url: "/v1/channels/whatsapp/webhook", body: (id: string, text: string) => waPayload(PHONES.nadia, text, id) },
    live_chat: { url: "/v1/channels/live-chat/webhook", body: (id: string, text: string) => ({ sessionId: "dup-session", messageId: id, customer: { phone: PHONES.priya, name: "Test" }, text }) },
    email: { url: "/v1/channels/email/inbound", body: (id: string, text: string) => ({ messageId: id, from: ARJUN_EMAIL, subject: "Itemised bill for November", text }) },
  } as const;

  for (const [channel, c] of Object.entries(CHANNELS)) {
    it(`${channel}: a repeat is answered as a duplicate and changes nothing, one after the other or at the same time`, async () => {
      const app = await boot();
      const events: Event[] = [];
      app.ctx.bus.subscribe((e) => events.push(e));
      await post(app, "/v1/agents/chiew/status", { status: "available" });
      const id = `dup-${channel}-${++seq}`;
      const first = WebhookResponse.parse((await post(app, c.url, c.body(id, "Hello, I need help with my account."))).json());
      await app.ctx.engine.settled();
      expect(first).toMatchObject({ accepted: 1, results: [{ messageId: id, duplicate: false }] });
      const chatId = first.results[0].chatId;
      const chat = () => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get()!;
      const snapshot = () => ({ chat: chat(), messages: app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, chatId)).all(), received: auditsOf(app, "webhook.message_received").length, events: events.filter((e) => e.type === "message.received").length });
      const before = snapshot();

      const again = WebhookResponse.parse((await post(app, c.url, c.body(id, "Hello, I need help with my account."))).json());
      await app.ctx.engine.settled();
      expect(again).toEqual({ accepted: 0, results: [{ messageId: id, chatId, duplicate: true, assignedTo: before.chat.agentId }] });
      // The same id with different text is still the same message: the channel's id decides.
      await post(app, c.url, c.body(id, "Different words, same message id."));
      await app.ctx.engine.settled();
      expect(snapshot()).toEqual(before);
      expect(app.ctx.db.select().from(schema.messages).where(eq(schema.messages.id, id)).all()).toHaveLength(1);

      // Two deliveries of a new id at the same moment: one message, one duplicate.
      const both = `dup-${channel}-${++seq}`;
      const [a, b] = await Promise.all([post(app, c.url, c.body(both, "Are you there?")), post(app, c.url, c.body(both, "Are you there?"))]);
      await app.ctx.engine.settled();
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      const dupFlags = [a, b].map((r) => WebhookResponse.parse(r.json()).results[0].duplicate).sort();
      expect(dupFlags).toEqual([false, true]);
      expect(app.ctx.db.select().from(schema.messages).where(eq(schema.messages.id, both)).all()).toHaveLength(1);
      expect(auditsOf(app, "webhook.message_received").filter((r) => JSON.parse(r.payload!).messageId === both)).toHaveLength(1);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Restart on the same database file
// ---------------------------------------------------------------------------------------------------------------------------------

describe("restart: a second app on the same database file", () => {
  it("keeps settings, chats, messages, audit rows and AI usage; sessions end, and signing in again works", async () => {
    const dir = mkdtempSync(join(tmpdir(), "airis-restart-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "airis.db");
    writeFileSync(file, freshDb().sqlite.serialize());

    // First run.
    const one = openDb(file);
    const first = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 }, { db: one.db, sqlite: one.sqlite });
    const rina = await bearerFor(first, "rina");
    expect((await first.inject({ method: "PUT", url: "/v1/settings/chat-timing", payload: { agentWaitAlertMin: 1 }, headers: rina })).statusCode).toBe(200);
    expect((await first.inject({ method: "PUT", url: "/v1/settings", payload: { turnArrowsAnimated: false }, headers: rina })).statusCode).toBe(200);
    await post(first, "/v1/agents/chiew/status", { status: "available" });
    await say(first, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await say(first, PHONES.nadia, "Yes, I’m here.");
    const sent = SendMessageResponse.parse((await post(first, `/v1/chats/${NADIA}/messages`, { text: "Asia Roam is RM 38 for 7 days." })).json());
    expect(sent.message).not.toBeNull();
    await first.ctx.engine.settled();
    const read = async (app: App, headers: Record<string, string> = {}) => ({
      timing: (await app.inject({ url: "/v1/settings/chat-timing", headers })).json(),
      display: (await app.inject({ url: "/v1/settings", headers })).json(),
      chat: ChatDetail.parse((await app.inject({ url: `/v1/chats/${NADIA}`, headers })).json()),
    });
    const before = await read(first, rina);
    const stored = rows(first);
    expect(before.timing.agentWaitAlertMin).toBe(1);
    expect(before.display.turnArrowsAnimated).toBe(false);
    expect(before.chat.messages.some((m) => m.id === sent.message!.id)).toBe(true);
    await first.close();
    one.sqlite.close();

    // Second run on the same file.
    const two = openDb(file);
    cleanups.push(() => two.sqlite.open && two.sqlite.close());
    const second = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 }, { db: two.db, sqlite: two.sqlite });
    apps.push(second);
    // Sessions live in memory: Rina's token from the first run is gone, and the web app is told so.
    expect((await second.inject({ url: "/v1/settings/history", headers: rina })).statusCode).toBe(401);
    expect((await second.inject({ url: "/v1/auth/session", headers: rina })).json()).toEqual({ active: false });
    expect((await second.inject({ url: `/v1/events?token=${rina.authorization.slice(7)}`, headers: ANONYMOUS })).statusCode).toBe(401);
    const rinaAgain = await bearerFor(second, "rina");
    const after = await read(second, rinaAgain);
    expect(after.timing).toEqual(before.timing);
    expect(after.display).toEqual(before.display);
    expect(after.chat.messages).toEqual(before.chat.messages);
    expect(after.chat.agentId).toBe(before.chat.agentId);
    const restored = rows(second);
    expect(restored.messages).toEqual(stored.messages);
    expect(restored.usage).toEqual(stored.usage);
    // Every audit row of the first run is there unchanged; the only new one is Rina signing in again.
    const byId = new Map(restored.audits.map((a) => [a.id, a]));
    for (const a of stored.audits) expect(byId.get(a.id), a.id).toEqual(a);
    expect(restored.audits.filter((a) => !stored.audits.some((s) => s.id === a.id)).map((a) => [a.action, a.actor])).toEqual([["auth.demo_signed_in", "rina"]]);
    expect(stored.audits.filter((a) => a.action === "settings.updated")).toHaveLength(2);
    // The settings history (read from the audit rows) still names Rina's changes.
    const history = (await second.inject({ url: "/v1/settings/history", headers: rinaAgain })).json() as { changes: Array<{ area: string; actor: string }> };
    expect(history.changes.slice(0, 2).map((c) => [c.area, c.actor])).toEqual([["display", "rina"], ["chat-timing", "rina"]]);
    // And it carries on: the next customer message and reply are written and audited.
    await say(second, PHONES.nadia, "Great, how do I add it?");
    const next = await post(second, `/v1/chats/${NADIA}/messages`, { text: "I can add it for you now." });
    expect(next.statusCode).toBe(200);
    expect(rows(second).audits.length).toBeGreaterThan(stored.audits.length);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The event stream drops and comes back
// ---------------------------------------------------------------------------------------------------------------------------------

describe("the event stream", () => {
  /** An open /v1/events connection that collects what it is sent until stopped. */
  async function stream(port: number, token: string) {
    const ctl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/v1/events?token=${token}`, { signal: ctl.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let text = "";
    const done = (async () => {
      try {
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) return;
          text += new TextDecoder().decode(value);
        }
      } catch {
        // aborted
      }
    })();
    return { text: () => text, stop: async () => (ctl.abort(), await done, text) };
  }
  const until = async (check: () => boolean, label: string, ms = 3000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it("a client that disconnects is unsubscribed, and once it reconnects it receives what is published after", async () => {
    const app = await boot();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as AddressInfo).port;
    const token = (await bearerFor(app, "chiew")).authorization.slice(7);
    const baseline = app.ctx.bus.size;

    const first = await stream(port, token);
    await until(() => first.text().includes("event: hello"), "the first hello");
    expect(app.ctx.bus.size).toBe(baseline + 1);
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "First connection line");
    await until(() => first.text().includes("First connection line"), "the first line");
    await first.stop();
    // The dropped connection lets go of its subscription, so nothing piles up.
    await until(() => app.ctx.bus.size === baseline, "the subscription to end");

    await say(app, PHONES.nadia, "Line while nobody listens");
    const second = await stream(port, token);
    await until(() => second.text().includes("event: hello"), "the second hello");
    await say(app, PHONES.nadia, "Line after the reconnect");
    await until(() => second.text().includes("Line after the reconnect"), "the line after the reconnect");
    const text = await second.stop();
    expect(text).toContain("event: message.received");
    await until(() => app.ctx.bus.size === baseline, "the second subscription to end");
  }, 20_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Unknown routes and internal errors
// ---------------------------------------------------------------------------------------------------------------------------------

describe("unknown routes and internal errors", () => {
  it("an unknown route or method is a JSON 404 { error }", async () => {
    const app = await boot();
    for (const [method, url] of [["GET", "/v1/nowhere"], ["POST", `/v1/chats/${NADIA}/not-a-route`], ["GET", "/not-an-app-route"], ["DELETE", `/v1/chats/${NADIA}`], ["PATCH", "/v1/settings"]] as const) {
      const r = await app.inject({ method, url, payload: method === "GET" ? undefined : {} });
      expect(r.statusCode, `${method} ${url}`).toBe(404);
      expect(r.headers["content-type"]).toMatch(/^application\/json/);
      expect(r.json()).toEqual({ error: "Not found" });
    }
  });

  it("a thrown internal error is a 500 with a plain { error }: no message, stack, path or value; the chat works again after", async () => {
    const app = await boot();
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    const engine = app.ctx.engine;
    const panel = engine.panel.bind(engine);
    engine.panel = () => {
      throw new TypeError("boom at /home/user/dairis/apps/api/src/airis/panel.ts:42 for 900314-18-5126 with sk-ant-test-SECRET");
    };
    const r = await app.inject(`/v1/chats/${NADIA}/airis`);
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: "Something went wrong" });
    for (const bit of ["boom", "TypeError", "stack", "panel.ts", "/home/", "900314", "sk-ant", "    at "]) expect(r.body).not.toContain(bit);
    expect(r.headers["x-correlation-id"]).toMatch(/^cor-/);

    // A response that breaks its own contract is a 500 too, with no zod detail.
    engine.panel = (() => ({ chatId: NADIA, step: "not-a-number" })) as unknown as typeof engine.panel;
    const broken = await app.inject(`/v1/chats/${NADIA}/airis`);
    expect(broken.statusCode).toBe(500);
    expect(broken.json()).toEqual({ error: "Response did not match its contract" });

    // Recovery: the next request is served normally, and the chat's lock was not left held.
    engine.panel = panel;
    expect((await app.inject(`/v1/chats/${NADIA}/airis`)).statusCode).toBe(200);
    expect((await post(app, `/v1/chats/${NADIA}/messages`, { text: "Asia Roam is RM 38 for 7 days." })).statusCode).toBe(200);
  });

  it("an error thrown under the chat's lock is a plain 500, writes no reply, and leaves the chat usable", async () => {
    const app = await boot();
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await say(app, PHONES.nadia, "Yes, I’m here.");
    // Storing the agent's message fails (a disk error, say), after the checks have run.
    const engine = app.ctx.engine as unknown as { postAgent: (...a: unknown[]) => Promise<unknown> };
    const postAgent = engine.postAgent;
    engine.postAgent = async () => {
      throw new Error("SQLITE_IOERR: disk I/O error writing /data/airis.db");
    };
    const failed = await post(app, `/v1/chats/${NADIA}/messages`, { text: "Asia Roam is RM 38 for 7 days." });
    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual({ error: "Something went wrong" });
    expect(agentMessages(app)).toEqual([]);
    engine.postAgent = postAgent;
    // The lock was let go: the next send on the same chat goes through at once.
    const ok = await post(app, `/v1/chats/${NADIA}/messages`, { text: "Asia Roam is RM 38 for 7 days with 5 GB of data." });
    expect(ok.statusCode).toBe(200);
    expect(SendMessageResponse.parse(ok.json()).message).not.toBeNull();
    expect(agentMessages(app)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// A refused send changes nothing
// ---------------------------------------------------------------------------------------------------------------------------------

describe("a refused send changes nothing", () => {
  const REPLY = "Asia Roam is RM 38 for 7 days.";
  const chatRow = (app: App, id = NADIA) => app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!;

  it("409 send_paused: no message, no ai_usage row and no audit row, as docs/send-pause.md says; the chat row is untouched", async () => {
    const app = await boot();
    expect((await app.inject({ method: "PUT", url: "/v1/settings/chat-timing", payload: { sendPauseSec: 30 }, headers: await bearerFor(app, "rina") })).statusCode).toBe(200);
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await say(app, PHONES.nadia, "Yes, I’m here.");
    expect((await post(app, `/v1/chats/${NADIA}/messages`, { text: REPLY })).statusCode).toBe(200);
    await app.ctx.engine.settled();
    const before = { ...rows(app), chat: chatRow(app) };
    const refused = await post(app, `/v1/chats/${NADIA}/messages`, { text: "It includes 5 GB of data." });
    expect(refused.statusCode).toBe(409);
    expect(SendPausedError.parse(refused.json()).code).toBe("send_paused");
    await app.ctx.engine.settled();
    expect({ ...rows(app), chat: chatRow(app) }).toEqual(before);
  });

  it("409 burst_settling: no message; one chat.burst_guard_warned audit row explains it", async () => {
    const app = await boot();
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    for (const text of ["Yes, I’m here.", "Which add-on is cheapest?", "And does it include calls?"]) await say(app, PHONES.nadia, text);
    const before = rows(app);
    const refused = await post(app, `/v1/chats/${NADIA}/messages`, { text: REPLY });
    expect(refused.statusCode).toBe(409);
    expect(BurstSettlingError.parse(refused.json())).toMatchObject({ code: "burst_settling", count: 3 });
    const after = rows(app);
    expect(after.messages).toEqual(before.messages);
    expect(after.usage).toEqual(before.usage);
    const added = after.audits.filter((a) => !before.audits.some((b) => b.id === a.id));
    expect(added.map((a) => [a.action, a.target])).toEqual([["chat.burst_guard_warned", NADIA]]);
    expect(JSON.parse(added[0].payload!)).toMatchObject({ count: 3 });
    expect(added[0].payload).not.toContain(REPLY);
  });

  it("a blocked reply (200, message null): no message to the customer; chat.message_blocked explains it, with no draft text", async () => {
    const app = await boot();
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    await say(app, PHONES.nadia, "Yes, I’m here.");
    const draft = "Asia Roam is RM 38 for 7 days. Please rate us 5 stars!";
    const before = rows(app);
    const r = SendMessageResponse.parse((await post(app, `/v1/chats/${NADIA}/messages`, { text: draft })).json());
    expect(r.message).toBeNull();
    expect(r.check.result).toBe("blocked");
    expect(rows(app).messages).toEqual(before.messages);
    const blocked = auditsOf(app, "chat.message_blocked");
    expect(blocked).toHaveLength(1);
    expect(JSON.parse(blocked[0].payload!)).toMatchObject({ messageId: null, check: "blocked", reason: "survey_solicitation", length: draft.length });
    expect(blocked[0].payload).not.toContain("rate us");
  });

  it("409 for an ended chat: nothing is written", async () => {
    const app = await boot();
    await post(app, "/v1/agents/chiew/status", { status: "available" });
    await say(app, PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
    expect((await post(app, `/v1/chats/${NADIA}/close`, { reason: "resolved" })).statusCode).toBe(200);
    await app.ctx.engine.settled();
    const before = { ...rows(app), chat: chatRow(app) };
    const refused = await post(app, `/v1/chats/${NADIA}/messages`, { text: REPLY });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: "This chat has ended" });
    expect({ ...rows(app), chat: chatRow(app) }).toEqual(before);
  });
});
