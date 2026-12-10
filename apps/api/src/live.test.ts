import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, like } from "drizzle-orm";
import { z } from "zod";
import { ChatList, ChatDetail, KnowledgeArticle, LiveNextResponse, Meta, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import { hashPassword, verifyPassword } from "./auth/livePassword.js";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";
import { SYSTEM_PROMPTS } from "./ai/prompts.js";
import { systemPromptFor } from "./ai/prompts.js";
import type { AirisModel, AirisRunResult, AirisTask } from "./ai/types.js";
import { createLiveModels, type Models } from "./ai/service.js";
import { loadScenarios } from "@dairis/scenarios";
import { articlesForChat } from "./live/enrich.js";
import { livePersonaScenarios } from "./live/world.js";
import { BUDGET_NOTICE, startOfDayKl } from "./live/arrivals.js";
import { freshDb, PHONES, waPayload, TEST_SIMULATOR_KEY } from "./testing.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
/** A call with no Live token here comes from the Simulator demo laptop: Chiew's Simulator session and the simulator's key (webhooks, customer turns). */
const simulatorSide = () => ({ [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY, authorization: `Bearer ${app.ctx.sessions.create("chiew", "simulator").token}` });

/** Live mode (docs/live-ewallet.md): sign-in, worlds, arrivals, providers and prompts. Throwaway password, fictional customers, no network. */

const USER = "demo-owner";
const PASSWORD = "throwaway-test-password-1";
const HASH = hashPassword(PASSWORD);

const BASE_ENV: AppEnv = {
  SIMULATOR_KEY: TEST_SIMULATOR_KEY,
  AI_PROVIDER: "mock",
  HEARTBEAT_MS: 15000,
  AIRIS_AUTO_DELAY_MS: 30000,
  CHAT_REMINDERS: "off",
  SEND_PAUSE: "off",
  NEXT_STEP_CHECK: "off",
  REPLY_CONSOLIDATION: "off",
  SMTP_HOST: "",
  MAILPIT_API: "http://127.0.0.1:1",
  LIVE_PRODUCTION_ENABLED: "true",
  LIVE_USERNAME: USER,
  LIVE_PASSWORD_HASH: HASH,
  LIVE_ARRIVAL_MIN_SECONDS: "20",
  LIVE_ARRIVAL_MAX_SECONDS: "40",
};

// The demo seed (about 290,000 rows) is built once per file. Doing it here, with room to spare, keeps the first test from paying for it against its own 5 s limit.
beforeAll(() => { freshDb(); }, 120_000);

let app: App;
afterEach(async () => {
  await app?.close();
});

async function boot(env: AppEnv = {}, liveModels?: Models): Promise<App> {
  const { sqlite, db } = freshDb();
  app = await buildApp({ db, sqlite, env: { ...BASE_ENV, ...env }, liveModels });
  return app;
}

const post = (url: string, payload: unknown, token?: string) => app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : simulatorSide() });
const get = (url: string, token?: string) => app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : simulatorSide() });
const auditRows = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();

async function liveToken(): Promise<string> {
  const r = await post("/v1/auth/live", { username: USER, password: PASSWORD });
  expect(r.statusCode).toBe(200);
  return Session.parse(r.json()).token;
}
async function simulatorToken(): Promise<string> {
  return Session.parse((await post("/v1/auth/demo", { mode: "simulator" })).json()).token;
}
/** A Simulator chat (Nadia, Kirana Mobile) so there is something in the telco world. Returns its id. */
async function telcoChat(): Promise<string> {
  await post("/v1/agents/chiew/status", { status: "available" }, await simulatorToken());
  const r = await post("/v1/channels/whatsapp/webhook", waPayload(PHONES.nadia, "Hi, I am travelling soon and need roaming."));
  expect(r.statusCode).toBe(200);
  return r.json().results[0].chatId as string;
}
const goAvailable = async (token: string) => expect((await post("/v1/agents/chiew/status", { status: "available" }, token)).statusCode).toBe(200);

describe("password hash", () => {
  it("verifies the right password only, and rejects a malformed hash", () => {
    expect(HASH).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(verifyPassword(PASSWORD, HASH)).toBe(true);
    expect(verifyPassword("another-password", HASH)).toBe(false);
    expect(verifyPassword(PASSWORD, "")).toBe(false);
    expect(verifyPassword(PASSWORD, "scrypt$zz$yy")).toBe(false);
    expect(verifyPassword(PASSWORD, undefined)).toBe(false);
  });

  it("accepts the same hash written with colons, for hosts that expand $ in env values", () => {
    const colons = HASH.replaceAll("$", ":");
    expect(verifyPassword(PASSWORD, colons)).toBe(true);
    expect(verifyPassword("another-password", colons)).toBe(false);
    expect(verifyPassword(PASSWORD, "scrypt:zz:yy")).toBe(false);
    // What Compose leaves of an unquoted $ hash: the salt and hash cut away.
    expect(verifyPassword(PASSWORD, "scrypt")).toBe(false);
  });
});

describe("POST /v1/auth/live", () => {
  it("403 when Live is not enabled, and audits it", async () => {
    await boot({ LIVE_PRODUCTION_ENABLED: "false" });
    const r = await post("/v1/auth/live", { username: USER, password: PASSWORD });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("Live Production is not enabled. Use Simulator mode.");
    expect(auditRows("auth.live_denied").map((a) => JSON.parse(a.payload ?? "{}").reason)).toEqual(["disabled"]);
  });

  it("403 when no username or hash is set up", async () => {
    await boot({ LIVE_PASSWORD_HASH: "" });
    const r = await post("/v1/auth/live", { username: USER, password: PASSWORD });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("Live sign-in is not set up yet.");
  });

  it("401 for a wrong username or a wrong password, with the username cut to 64 characters and no password anywhere", async () => {
    await boot();
    const wrongPassword = await post("/v1/auth/live", { username: USER, password: "not-the-password-xyz" });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json().error).toBe("That username or password is not right.");
    const long = "u".repeat(100);
    expect((await post("/v1/auth/live", { username: long, password: PASSWORD })).statusCode).toBe(401);
    const rows = auditRows("auth.live_denied").map((a) => JSON.parse(a.payload ?? "{}"));
    expect(rows.map((p) => p.reason)).toEqual(["bad_credentials", "bad_credentials"]);
    expect(rows[1].username).toBe("u".repeat(64));
  });

  it("429 after 5 failures, even for the right password", async () => {
    await boot();
    for (let i = 0; i < 5; i++) expect((await post("/v1/auth/live", { username: USER, password: `wrong-${i}` })).statusCode).toBe(401);
    const locked = await post("/v1/auth/live", { username: USER, password: PASSWORD });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toBe("Too many attempts. Try again in a few minutes.");
  });

  it("signs in with a production session in the e-wallet world, and the password never appears in an audit row, a response or the hash itself", async () => {
    await boot();
    await post("/v1/auth/live", { username: USER, password: "wrong-one-first" });
    const r = await post("/v1/auth/live", { username: USER, password: PASSWORD });
    expect(r.statusCode).toBe(200);
    const s = Session.parse(r.json());
    expect(s).toMatchObject({ agentId: "chiew", mode: "production", world: "ewallet" });
    expect(r.headers["set-cookie"]).toContain("airis_session=");
    expect(auditRows("auth.live_signed_in")).toHaveLength(1);
    const everything = JSON.stringify(app.ctx.db.select().from(schema.auditEvents).all()) + r.body + JSON.stringify(r.headers);
    expect(everything).not.toContain(PASSWORD);
    expect(everything).not.toContain("wrong-one-first");
    expect(HASH).not.toContain(PASSWORD);
  });

  it("keeps /v1/auth/demo closed for production, with the flag on or off", async () => {
    await boot();
    const r = await post("/v1/auth/demo", { mode: "production" });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("Use the Live sign-in.");
    expect(auditRows("auth.demo_denied")).toHaveLength(1);
  });

  it("a Simulator sign-in is in the telco world", async () => {
    await boot();
    expect(Session.parse((await post("/v1/auth/demo", { mode: "simulator" })).json())).toMatchObject({ mode: "simulator", world: "telco" });
  });
});

describe("session status and Sign Out", () => {
  it("says whether a token is still known, ends it on Sign Out with an audit row, and clears the cookie", async () => {
    await boot();
    const live = await liveToken();
    expect((await get("/v1/auth/session", live)).json()).toEqual({ active: true });
    expect((await app.inject({ url: "/v1/auth/session" })).json()).toEqual({ active: false });
    expect((await get("/v1/auth/session", "token-from-before-a-restart")).json()).toEqual({ active: false });

    const out = await post("/v1/auth/sign-out", undefined, live);
    expect(out.statusCode).toBe(200);
    expect(out.json()).toEqual({ ok: true });
    expect(out.headers["set-cookie"]).toContain("Max-Age=0");
    expect(auditRows("auth.signed_out").map((r) => JSON.parse(r.payload ?? "{}"))).toEqual([{ mode: "production", world: "ewallet" }]);
    expect((await get("/v1/auth/session", live)).json()).toEqual({ active: false });
    expect((await app.inject({ url: `/v1/events?token=${live}` })).statusCode).toBe(401);

    // An unknown token signs out quietly: 200, no audit row.
    expect((await post("/v1/auth/sign-out", undefined, "token-from-before-a-restart")).statusCode).toBe(200);
    expect(auditRows("auth.signed_out")).toHaveLength(1);
  });
});

describe("worlds", () => {
  it("availability and slots are per world", async () => {
    await boot();
    const live = await liveToken();
    await goAvailable(live);
    const inLive = (await get("/v1/agents/chiew", live)).json();
    expect(inLive).toMatchObject({ status: "available", team: "Sutera Pay Care" });
    const inSimulator = (await get("/v1/agents/chiew", await simulatorToken())).json();
    expect(inSimulator.status).toBe("offline");
    expect(inSimulator.team).not.toBe("Sutera Pay Care");
    expect((await get("/v1/agents/chiew")).json().status).toBe("offline");
  });

  it("a Live session lists only e-wallet chats and a Simulator session only telco chats; the other world is 404", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = await liveToken();
    const sim = await simulatorToken();
    await telcoChat();
    await goAvailable(live);
    const arrival = LiveNextResponse.parse(await app.ctx.live.next());
    expect((await post("/v1/channels/whatsapp/webhook", waPayload(arrival.from, arrival.opener))).statusCode).toBe(200);

    const liveList = ChatList.parse((await get("/v1/chats", live)).json());
    expect(liveList.chats.map((c) => c.id)).toEqual([arrival.chatId]);
    expect(liveList.chats[0].agentId).toBe("chiew");
    const simList = ChatList.parse((await get("/v1/chats", sim)).json());
    expect(simList.chats.length).toBeGreaterThan(0);
    expect(simList.chats.every((c) => !c.id.startsWith("L-"))).toBe(true);

    expect(ChatDetail.parse((await get(`/v1/chats/${arrival.chatId}`, live)).json()).messages[0].text).toBe(arrival.opener);
    expect((await get(`/v1/chats/${arrival.chatId}`, sim)).statusCode).toBe(404);
    expect((await get(`/v1/chats/${arrival.chatId}/audit`, sim)).statusCode).toBe(404);
    expect((await get(`/v1/chats/${arrival.chatId}/airis`, sim)).statusCode).toBe(404);
    const telcoId = simList.chats[0].id;
    expect((await get(`/v1/chats/${telcoId}`, live)).statusCode).toBe(404);
    expect((await post(`/v1/chats/${telcoId}/close`, { reason: "resolved" }, live)).statusCode).toBe(404);
    const telcoCustomer = simList.chats[0].customerId;
    expect((await get(`/v1/customers/${telcoCustomer}/journey`, live)).statusCode).toBe(404);
  });

  it("a Live customer waits for a Live agent only, and a Simulator availability change does not assign it", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = await liveToken();
    await goAvailable(live);
    await post("/v1/agents/chiew/status", { status: "offline" }, live);
    await goAvailable(live);
    const a = LiveNextResponse.parse(await app.ctx.live.next());
    await post("/v1/agents/chiew/status", { status: "offline" }, live);
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()?.agentId).toBeNull();
    // The Simulator's own Available switch must leave the Live queue alone.
    await post("/v1/agents/chiew/status", { status: "available" }, await simulatorToken());
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()?.agentId).toBeNull();
    await goAvailable(live);
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()?.agentId).toBe("chiew");
  });

  it("serves Sutera Pay articles with the caption to a Live session, and Kirana articles to a Simulator session", async () => {
    await boot();
    const live = await liveToken();
    const a = KnowledgeArticle.parse((await get("/v1/knowledge/KB-SP-01", live)).json());
    expect(a.caption).toBe("Sutera Pay policy · Fictional, for the demo");
    expect(a.points.length).toBeGreaterThan(0);
    expect((await get("/v1/knowledge/KB-SP-01", await simulatorToken())).statusCode).toBe(404);
  });

  it("streams only the session's world on /v1/events", async () => {
    await boot();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const live = await liveToken();
    const sim = await simulatorToken();
    const telcoId = await telcoChat();
    app.ctx.db.insert(schema.customers).values({ id: "cus-live-9999", nameMasked: "A•••• B.", nameFull: "Aina B.", nricMasked: "900101-18-••••", nricFull: "900101-18-0001", phoneMasked: "+60 12-••• 0001", phoneFull: "+60 12-000 0001", account: "Sutera Pay Wallet · Basic", address: null, accountNo: null, email: "a@example.com", passportMasked: null, passportFull: null }).run();
    app.ctx.db.insert(schema.chats).values({ id: "L-9999", customerId: "cus-live-9999", agentId: null, scenarioId: "inquiry_limit", world: "ewallet", section: "warm", step: 0, verified: false, emotion: null, closeReason: null, caseAction: null, createdAt: new Date().toISOString() }).run();

    const collect = async (token: string, extra = "", headers: Record<string, string> = {}) => {
      const ctl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/v1/events?token=${token}${extra}`, { signal: ctl.signal, headers });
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
      return { stop: async () => (ctl.abort(), await done, text) };
    };
    const a = await collect(live);
    const b = await collect(sim);
    // Every world is for the chat simulator's key only; a person's Simulator session asking for it still sees telco only.
    const c = await collect("", "&world=all", { [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY });
    const d = await collect(sim, "&world=all");
    await new Promise((r) => setTimeout(r, 100));
    app.ctx.bus.publish({ type: "message.received", chatId: telcoId, from: "customer", text: "telco line" });
    app.ctx.bus.publish({ type: "message.received", chatId: "L-9999", from: "customer", text: "ewallet line" });
    app.ctx.bus.publish({ type: "agent.status_changed", agentId: "chiew", status: "available", at: new Date().toISOString(), world: "ewallet" });
    await new Promise((r) => setTimeout(r, 150));
    const [liveText, simText, allText, personAllText] = [await a.stop(), await b.stop(), await c.stop(), await d.stop()];
    expect(liveText).toContain("ewallet line");
    expect(liveText).not.toContain("telco line");
    expect(liveText).toContain('"world":"ewallet"');
    expect(simText).toContain("telco line");
    expect(simText).not.toContain("ewallet line");
    expect(simText).not.toContain('"world":"ewallet"');
    expect(allText).toContain("telco line");
    expect(allText).toContain("ewallet line");
    expect(personAllText).toContain("telco line");
    expect(personAllText).not.toContain("ewallet line");
  });
});

describe("arrivals", () => {
  it("brings nobody in while Live is off or the agent is offline", async () => {
    await boot({ LIVE_PRODUCTION_ENABLED: "false" });
    expect(app.ctx.live.why()).toBe("disabled");
    await app.close();
    await boot();
    expect(app.ctx.live.why()).toBe("offline");
    expect((await post("/v1/simulator/live/next", {})).statusCode).toBe(204);
  });

  it("keeps the inbox at slots plus 1, 20 to 40 seconds apart", async () => {
    await boot();
    let now = Date.parse("2026-12-08T10:00:00+08:00");
    app.ctx.live.setClock(() => now);
    app.ctx.live.setRand(() => 0.5); // a 30 second gap
    await goAvailable(await liveToken());
    const slots = app.ctx.db.select().from(schema.agents).where(eq(schema.agents.id, "chiew")).get()!.maxSlots;
    expect(slots).toBe(3);

    const first = LiveNextResponse.parse(await app.ctx.live.next());
    expect(first.chatId).toMatch(/^L-/);
    now += 29_000;
    expect(app.ctx.live.why()).toBe("gap");
    expect((await post("/v1/simulator/live/next", {})).statusCode).toBe(204);
    now += 2_000;
    expect(app.ctx.live.why()).toBeNull();
    let made = 1;
    for (;;) {
      const out = await app.ctx.live.next();
      if ("none" in out) {
        expect(out.none).toBe("full");
        break;
      }
      made++;
      now += 31_000;
    }
    expect(made).toBe(slots + 1);
    // A closed chat frees room for one more.
    app.ctx.db.update(schema.chats).set({ section: "ended" }).where(eq(schema.chats.id, first.chatId)).run();
    now += 31_000;
    expect(app.ctx.live.why()).toBeNull();
    expect(auditRows("live.customer_arrived")).toHaveLength(slots + 1);
  });

  it("uses the shortest and longest gap the random number allows", async () => {
    await boot();
    let now = Date.parse("2026-12-08T10:00:00+08:00");
    app.ctx.live.setClock(() => now);
    await goAvailable(await liveToken());
    app.ctx.live.setRand(() => 0);
    await app.ctx.live.next();
    now += 19_999;
    expect(app.ctx.live.why()).toBe("gap");
    now += 2;
    expect(app.ctx.live.why()).toBeNull();
    app.ctx.live.setRand(() => 0.999999);
    await app.ctx.live.next();
    now += 39_000;
    expect(app.ctx.live.why()).toBe("gap");
    now += 1_001;
    expect(app.ctx.live.why()).toBeNull();
  });

  it("stops at LIVE_MAX_CUSTOMERS per day", async () => {
    await boot({ LIVE_MAX_CUSTOMERS: "2", LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    await goAvailable(await liveToken());
    await app.ctx.live.next();
    await app.ctx.live.next();
    expect(await app.ctx.live.next()).toEqual({ none: "daily_limit" });
  });

  it("stops when today's live AI cost reaches the budget, says so in the inbox and audits it once", async () => {
    await boot({ LIVE_DAILY_BUDGET_RM: "1", LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = await liveToken();
    const telcoId = await telcoChat();
    await goAvailable(live);
    const first = LiveNextResponse.parse(await app.ctx.live.next());
    expect(ChatList.parse((await get("/v1/chats", live)).json()).notice).toBeNull();
    const at = new Date().toISOString();
    // A telco call costs nothing against the Live budget; a Live call does.
    app.ctx.db.insert(schema.aiUsage).values({ id: "use-t", evaluationId: null, task: "emotion", provider: "mock", model: "m", tokensIn: 1, tokensOut: 1, transcriptionMin: 0, costRm: 50, at, chatId: telcoId, tokensCached: 0, fullHistoryTokensEst: null, cacheHit: false }).run();
    expect(app.ctx.live.budgetReached()).toBe(false);
    app.ctx.db.insert(schema.aiUsage).values({ id: "use-l", evaluationId: null, task: "emotion", provider: "mock", model: "m", tokensIn: 1, tokensOut: 1, transcriptionMin: 0, costRm: 1.25, at, chatId: first.chatId, tokensCached: 0, fullHistoryTokensEst: null, cacheHit: false }).run();
    expect(app.ctx.live.budgetReached()).toBe(true);
    expect(await app.ctx.live.next()).toEqual({ none: "budget" });
    expect(await app.ctx.live.next()).toEqual({ none: "budget" });
    expect(ChatList.parse((await get("/v1/chats", live)).json()).notice).toBe(BUDGET_NOTICE);
    expect(BUDGET_NOTICE).toBe("Live AI budget reached for today. New customers are paused.");
    expect(auditRows("live.budget_reached")).toHaveLength(1);
    // Tomorrow starts again from zero: yesterday's cost does not count.
    expect(app.ctx.live.budgetReached(new Date(Date.now() + 30 * 3600_000))).toBe(false);
  });

  it("creates fictional customers: unissued place-of-birth codes, a 000 phone block, unique and unmasked only in the database", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0", LIVE_MAX_CUSTOMERS: "50" });
    await goAvailable(await liveToken());
    for (let i = 0; i < 4; i++) {
      const a = LiveNextResponse.parse(await app.ctx.live.next());
      expect(a.from).toMatch(/^601\d000\d{4}$/);
      app.ctx.db.update(schema.chats).set({ section: "ended" }).where(eq(schema.chats.id, a.chatId)).run();
    }
    const rows = app.ctx.db.select().from(schema.customers).where(like(schema.customers.id, "cus-live-%")).all();
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.nricFull).toMatch(/^\d{6}-(18|19|20)-\d{4}$/);
      expect(r.phoneFull).toMatch(/^\+60 1\d-000 \d{4}$/);
      expect(r.nricMasked).toContain("••");
    }
    expect(new Set(rows.map((r) => r.nricFull)).size).toBe(4);
  });
});

// ---------- providers and prompts ----------

function fakeLiveModels() {
  const calls: Array<{ task: AirisTask; input: Record<string, any> }> = [];
  const canned = (task: AirisTask): unknown => {
    switch (task) {
      case "play_customer":
        return { text: "This is the fake live customer line." };
      case "emotion":
        return { emotion: "Concerned" };
      case "abuse_detect":
        return { abusive: false, severity: "none" };
      case "handover_summary":
        return { path: "Wallet › Support", summary: "Customer asks about a wallet limit", intent: "raise_wallet_limit", language: "English" };
      case "case_check":
        return { action: "new", linkedTicket: "", reasons: ["No open case"], confidence: 0.9, verdict: "New Case", tone: "ok" };
      case "message_check":
        return { result: "passed", reason: "", rewrite: "" };
      case "suggest_reply":
        return { reply: "A fake suggested reply." };
      default:
        return {};
    }
  };
  const model: AirisModel = {
    provider: "anthropic",
    model: "fake-live-1",
    async run<T>(task: AirisTask, input: unknown, schema: z.ZodType<T>): Promise<AirisRunResult<T>> {
      calls.push({ task, input: input as Record<string, any> });
      return { output: canned(task) as T, confidence: 0.95, model: "fake-live-1", tokensIn: 100, tokensOut: 20, tokensCached: 0, costRm: 0.01, latencyMs: 1 };
    },
  };
  return { calls, models: { primary: model, reference: model, info: { requested: "anthropic", active: "anthropic", ready: true } } satisfies Models };
}

describe("prompts", () => {
  const tasks = Object.keys(SYSTEM_PROMPTS) as AirisTask[];
  it("e-wallet prompts name Sutera Pay and never Kirana", () => {
    for (const task of tasks) {
      const p = systemPromptFor(task, { world: "ewallet" });
      expect(p, task).toContain("Sutera Pay");
      expect(p, task).not.toMatch(/Kirana/i);
      expect(p, task).not.toContain("roaming_activation");
    }
  });
  it("telco prompts are unchanged", () => {
    for (const task of tasks) {
      expect(systemPromptFor(task, { scenarioId: "nadia-roaming" })).toBe(SYSTEM_PROMPTS[task]);
      expect(systemPromptFor(task)).toBe(SYSTEM_PROMPTS[task]);
    }
  });
  it("the e-wallet message check, suggest_reply and play_customer prompts carry the policy and persona instructions", () => {
    expect(systemPromptFor("message_check", { world: "ewallet" })).toContain("articles");
    expect(systemPromptFor("suggest_reply", { world: "ewallet" })).toContain("articles");
    expect(systemPromptFor("play_customer", { world: "ewallet" })).toContain("persona");
  });
});

describe("the live provider", () => {
  it("serves e-wallet chats and leaves telco chats on the main provider (ai_usage.provider)", async () => {
    const fake = fakeLiveModels();
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" }, fake.models);
    const live = await liveToken();
    await goAvailable(live);
    const arrival = LiveNextResponse.parse(await app.ctx.live.next());
    expect(arrival.opener).toBe("This is the fake live customer line.");
    expect((await post("/v1/channels/whatsapp/webhook", waPayload(arrival.from, arrival.opener))).statusCode).toBe(200);

    const turn = (await post("/v1/simulator/customer-turn", { chatId: arrival.chatId })).json();
    expect(turn).toMatchObject({ text: "This is the fake live customer line.", from: arrival.from, name: arrival.name });

    const usage = app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.chatId, arrival.chatId)).all();
    expect(usage.length).toBeGreaterThan(2);
    expect(new Set(usage.map((u) => u.provider))).toEqual(new Set(["anthropic"]));

    // A telco chat still runs on the main (mock) provider.
    const sim = await simulatorToken();
    const telcoId = await telcoChat();
    const telcoUsage = app.ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.chatId, telcoId)).all();
    expect(telcoUsage.length).toBeGreaterThan(0);
    expect(new Set(telcoUsage.map((u) => u.provider))).toEqual(new Set(["mock"]));

    // What the model saw: the e-wallet world, the persona, the masked identity, never a full NRIC or phone number.
    const turns = fake.calls.filter((c) => c.task === "play_customer");
    expect(turns.length).toBe(2);
    for (const c of turns) {
      expect(c.input.world).toBe("ewallet");
      expect(c.input.persona.goal).toBeTruthy();
      expect(c.input.persona.facts.length).toBeGreaterThan(0);
      const seen = JSON.stringify(c.input);
      const customer = app.ctx.db.select().from(schema.customers).where(like(schema.customers.id, "cus-live-%")).get()!;
      expect(seen).not.toContain(customer.nricFull);
      expect(seen).not.toContain(customer.phoneFull);
      expect(seen).not.toContain(customer.phoneFull.replace(/\D/g, ""));
    }
    expect(turns[0].input.transcript).toEqual([]);
    expect(fake.calls.filter((c) => c.task === "message_check" || c.task === "suggest_reply").every((c) => c.input.world === "ewallet")).toBe(true);
  });

  it("puts a Live chat in Active Chats once the customer has written (Live has no Pulse Check), with the wallet tier labelled as a tier", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    await goAvailable(await liveToken());
    const arrival = LiveNextResponse.parse(await app.ctx.live.next());
    expect((await post("/v1/channels/whatsapp/webhook", waPayload(arrival.from, arrival.opener))).statusCode).toBe(200);
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, arrival.chatId)).get()!;
    expect(chat.section).toBe("active");
    const customer = app.ctx.db.select().from(schema.customers).where(eq(schema.customers.id, chat.customerId)).get()!;
    expect(customer.account).toMatch(/^Sutera Pay Wallet · (Basic|Verified) Tier$/);
  });

  it("falls back to the Opener from the YAML when the live call fails", async () => {
    const broken: AirisModel = { provider: "anthropic", model: "fake-live-1", run: async () => { throw new Error("offline"); } };
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" }, { primary: broken, reference: broken });
    await goAvailable(await liveToken());
    const a = LiveNextResponse.parse(await app.ctx.live.next());
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()!;
    const persona = app.ctx.scenarios.live.personas.find((p) => p.id === chat.scenarioId)!;
    expect(persona.openers).toContain(a.opener);
    expect(auditRows("live.customer_arrived").map((r) => JSON.parse(r.payload ?? "{}").opener)).toEqual(["fallback"]);
  });

  it("without a model key the Live pill reads Mock and /v1/meta says so", async () => {
    await boot({ AI_PROVIDER: "mock", AI_PROVIDER_LIVE: "anthropic", ANTHROPIC_API_KEY: "" });
    const meta = Meta.parse((await get("/v1/meta")).json());
    expect(meta.liveAi).toMatchObject({ requested: "anthropic", active: "mock", ready: false });
    expect(meta.aiProvider).toBe("mock");
  });
});

describe("the Mock provider as the customer", () => {
  it("plays the persona's mockLines in order, and says thanks once after 12 turns", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = await liveToken();
    await goAvailable(live);
    const arrival = LiveNextResponse.parse(await app.ctx.live.next());
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, arrival.chatId)).get()!;
    const persona = app.ctx.scenarios.live.personas.find((p) => p.id === chat.scenarioId)!;
    expect(arrival.opener).toBe(persona.openers[0]);
    // The customer's lines go in the database directly: the point here is what the Mock says next.
    const say = (text: string, n: number) => app.ctx.db.insert(schema.messages).values({ id: `m-${n}`, chatId: chat.id, sender: "customer", text, tag: null, checkResult: null, sentAt: new Date(Date.now() + n).toISOString() }).run();
    await post("/v1/channels/whatsapp/webhook", waPayload(arrival.from, arrival.opener));
    for (let i = 0; i < 3; i++) {
      const turn = (await post("/v1/simulator/customer-turn", { chatId: chat.id })).json();
      expect(turn.text).toBe(persona.mockLines[i]);
      expect(turn.pace).toMatch(/^(fast|normal|slow)$/);
      say(turn.text, i + 1);
    }
    for (let n = 4; n <= 11; n++) say(`More words ${n}`, n);
    const closing = (await post("/v1/simulator/customer-turn", { chatId: chat.id })).json();
    expect(closing.text).toBe("Thanks, that is all for now.");
    say(closing.text, 12);
    expect((await post("/v1/simulator/customer-turn", { chatId: chat.id })).statusCode).toBe(409);
  });

  it("is on whatever FREE_TEXT_MODE says, and a telco chat still needs it", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0", FREE_TEXT_MODE: "false" });
    await goAvailable(await liveToken());
    const a = LiveNextResponse.parse(await app.ctx.live.next());
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
    expect((await post("/v1/simulator/customer-turn", { chatId: a.chatId })).statusCode).toBe(200);
    expect((await post("/v1/simulator/customer-turn", { chatId: await telcoChat() })).statusCode).toBe(409);
  });

  it("offers the top article's answer when the model gives no usable suggested reply, and audits the fallback", async () => {
    const scen = loadScenarios();
    const real = createLiveModels(BASE_ENV, livePersonaScenarios(scen), scen.live);
    // A provider whose suggest_reply comes back empty, as a failed or timed-out real call does.
    const empty = (m: AirisModel): AirisModel => ({
      provider: m.provider,
      model: m.model,
      run: (async (task: AirisTask, input: unknown, schema: z.ZodTypeAny) => {
        const r = await m.run(task, input, schema);
        return task === "suggest_reply" ? { ...r, output: { reply: "" } } : r;
      }) as AirisModel["run"],
    });
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" }, { primary: empty(real.primary), reference: empty(real.reference) });
    const live = await liveToken();
    await goAvailable(live);
    const a = LiveNextResponse.parse(await app.ctx.live.next());
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()!;
    const top = articlesForChat(app.ctx, chat, 1)[0];
    expect(top.agentAnswer.length).toBeGreaterThan(10);
    expect((await get(`/v1/chats/${a.chatId}/airis`, live)).json().suggestedReply).toBe(top.agentAnswer.trim());
    expect(auditRows("airis.suggestion_fallback").map((r) => JSON.parse(r.payload ?? "{}"))).toEqual([{ step: 0, world: "ewallet", source: "article" }]);
  });

  it("keeps the Live customer who waits for a free slot warm, and the AI customer does not answer it", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = await liveToken();
    await goAvailable(live);
    const arrived = [];
    for (let i = 0; i < 4; i++) {
      const a = LiveNextResponse.parse(await app.ctx.live.next());
      await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
      arrived.push(a.chatId);
    }
    const rows = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.world, "ewallet")).all();
    const waiting = rows.filter((c) => c.agentId === null);
    expect(waiting).toHaveLength(1);
    const msgs = ChatDetail.parse((await get(`/v1/chats/${waiting[0].id}`, live)).json()).messages;
    expect(msgs.map((m) => [m.sender, m.tag])).toEqual([["customer", null], ["airis", app.ctx.scenarios.reminders.keepWarm.tag]]);
    expect((await post("/v1/simulator/customer-turn", { chatId: waiting[0].id })).statusCode).toBe(409);
    for (const c of rows.filter((r) => r.agentId)) expect(ChatDetail.parse((await get(`/v1/chats/${c.id}`, live)).json()).messages.some((m) => m.tag === app.ctx.scenarios.reminders.keepWarm.tag)).toBe(false);
  });

  it("offers Verify Identity once the customer has written, asks the YAML question, and unmasks one field after 3 of 3", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = await liveToken();
    await goAvailable(live);
    const a = LiveNextResponse.parse(await app.ctx.live.next());
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
    const panel = () => get(`/v1/chats/${a.chatId}/airis`, live).then((r) => r.json());
    expect((await panel()).nextAgentAction).toBe("Verify Identity");
    expect((await post(`/v1/chats/${a.chatId}/reveal`, { field: "nric" }, live)).statusCode).toBe(403);

    expect((await post(`/v1/chats/${a.chatId}/actions`, { type: "verify_identity" }, live)).statusCode).toBe(200);
    const detail = ChatDetail.parse((await get(`/v1/chats/${a.chatId}`, live)).json());
    expect(detail.messages.some((m) => m.sender === "airis" && m.text === app.ctx.scenarios.live.brand.verifyQuestion)).toBe(true);
    expect((await panel()).nextAgentAction).toBeNull();

    // The Live customer answers with the step's tokens, as liveCustomerTurn does.
    for (const t of ["[Answer: date of birth]", "[Answer: NRIC last 4]", "[Answer: phone number]"]) await post("/v1/channels/whatsapp/webhook", waPayload(a.from, t));
    expect((await panel()).verification).toMatchObject({ required: true, passed: 3, of: 3, verified: true });
    // The Suggested Reply keeps coming after verification (the verify step carries sug too).
    expect((await panel()).suggestedReply).toEqual(expect.any(String));
    const shown = await post(`/v1/chats/${a.chatId}/reveal`, { field: "nric" }, live);
    expect(shown.statusCode).toBe(200);
    expect(shown.json().value).toMatch(/^\d{6}-(18|19|20)-\d{4}$/);
  });

  it("answers an identity check with a token and the Agent Brief names a Sutera Pay article", async () => {
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = await liveToken();
    await goAvailable(live);
    const a = LiveNextResponse.parse(await app.ctx.live.next());
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
    const panel = (await get(`/v1/chats/${a.chatId}/airis`, live)).json();
    expect(panel.brief.article.id).toMatch(/^KB-SP-\d\d$/);
    expect(panel.brief.playbook).toBeNull();
    expect(panel.surveyOnClose).toBeNull();
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, a.chatId)).get()!;
    const persona = app.ctx.scenarios.live.personas.find((p) => p.id === chat.scenarioId)!;
    expect(panel.brief.now).toBe(persona.label);
    expect(persona.kbArticles).toContain(panel.brief.article.id);
  });

  it("Agent Brief So Far in a Live chat starts empty and then counts the replies the agent sent", async () => {
    // A fixed, calm persona: a random rude one schedules its warning after AIRIS_AUTO_DELAY_MS (30 s here), and settled() would wait for it.
    await boot({ LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0", LIVE_PERSONA_ORDER: "inquiry_limit" });
    const live = await liveToken();
    await goAvailable(live);
    const a = LiveNextResponse.parse(await app.ctx.live.next());
    await post("/v1/channels/whatsapp/webhook", waPayload(a.from, a.opener));
    expect((await get(`/v1/chats/${a.chatId}/airis`, live)).json().brief.soFar).toEqual([]);
    const sent = await post(`/v1/chats/${a.chatId}/messages`, { text: "Thanks for waiting, I am checking this for you now." }, live);
    expect(sent.statusCode).toBe(200);
    await app.ctx.engine.settled();
    expect((await get(`/v1/chats/${a.chatId}/airis`, live)).json().brief.soFar).toEqual(["Reply sent"]);
  });
});
