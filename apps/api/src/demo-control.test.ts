import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { DemoChatView, DemoCustomerMessageResponse, DemoEvents, DemoRunState, DemoScenarioSets, type DemoSetId, type Event, type InteractionChannel } from "@dairis/contracts";
import { loadScenarios, playedScenario } from "@dairis/scenarios";
import { createSimulator, customerPost } from "../../simulator/src/simulator.js";
import { writeAudit } from "./audit/index.js";
import { readDemoRun } from "./demo/run.js";
import { nextEvaluationId } from "./quality/evaluations.js";
import { freshDb, makeTestApp, ANONYMOUS, TEST_SIMULATOR_KEY } from "./testing.js";
import type { App } from "./app.js";
import type { AppEnv } from "./context.js";

/** Demo Control Center (docs/behavioral-intelligence.md section 8): routes, reset, event stream, customer messages and simulator playback. */

const SC = loadScenarios();
const scenario = (id: string) => SC.chats.find((c) => c.id === id)!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 8000, label = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${label}`);
}

const ROUTES: { method: "GET" | "POST"; url: string; payload?: unknown }[] = [
  { method: "GET", url: "/v1/demo/scenario-sets" },
  { method: "GET", url: "/v1/demo/run" },
  { method: "POST", url: "/v1/demo/run", payload: { setId: "email" } },
  { method: "POST", url: "/v1/demo/customer-message", payload: { chatId: "C-1001", text: "Hello" } },
  { method: "GET", url: "/v1/demo/events" },
  { method: "GET", url: "/v1/demo/chats/C-1001" },
];

let app: App;
let token: string;
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
async function signIn(a: App, agentId = "chiew") {
  const r = await a.inject({ method: "POST", url: "/v1/auth/demo", payload: { mode: "simulator", agentId } });
  expect(r.statusCode).toBe(200);
  return r.json().token as string;
}
function useApp(env: AppEnv = {}) {
  beforeEach(async () => {
    app = await makeTestApp(env);
    token = await signIn(app);
  });
  afterEach(async () => {
    await app.close();
  });
}
const get = (url: string, t = token) => app.inject({ method: "GET", url, headers: bearer(t) });
const post = (url: string, payload: unknown, t = token) => app.inject({ method: "POST", url, payload: payload as object, headers: bearer(t) });
async function start(setId: DemoSetId) {
  const r = await post("/v1/demo/run", { setId });
  expect(r.statusCode).toBe(200);
  return DemoRunState.parse(r.json());
}
const available = () => post("/v1/agents/chiew/status", { status: "available" });
/** A customer's message through their channel route for this run: the same payload the simulator posts. */
async function customerSays(scenarioId: string, channel: InteractionChannel, chatId: string, text: string, id: string, first = true) {
  const { path, body } = customerPost(playedScenario(scenario(scenarioId), channel, chatId), id, text, first);
  const r = await app.inject({ method: "POST", url: path, payload: body as object });
  expect(r.statusCode).toBe(200);
  await app.ctx.engine.settled();
}
const rows = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
const audits = (action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();
const count = (table: string) => app.ctx.db.get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${table}`))!.n;

/** One Live (e-wallet) customer with a chat, a message, a ticket, a contact, a survey and a focus signal, written directly. */
function addLiveRows() {
  const db = app.ctx.db;
  db.insert(schema.customers).values({ id: "cus-live-t1", nameMasked: "L*** T***", nameFull: "Live Test", nricMasked: "XXXXXX-XX-0001", nricFull: "900101-19-0001", phoneMasked: "+60 12-000 ****", phoneFull: "+60 12-000 0099", account: "Sutera Pay" }).run();
  db.insert(schema.chats).values({ id: "L-T1", customerId: "cus-live-t1", agentId: null, scenarioId: "live", world: "ewallet", channel: "whatsapp", section: "active", step: 0, verified: false, emotion: null, closeReason: null, caseAction: null, createdAt: new Date().toISOString() }).run();
  db.insert(schema.messages).values({ id: "lm-1", chatId: "L-T1", sender: "customer", text: "Live hello", tag: null, checkResult: null, sentAt: new Date().toISOString() }).run();
  db.insert(schema.tickets).values({ id: "LT-1", customerId: "cus-live-t1", status: "open", category: "Wallet", assignedTo: null, openedAt: "2026-12-10", closedAt: null }).run();
  db.insert(schema.contacts).values({ id: "LC-1", customerId: "cus-live-t1", channel: "WhatsApp", startedAt: "2026-12-10", summary: "Live contact", ticketId: "LT-1" }).run();
  db.insert(schema.surveys).values({ id: "LS-1", ticketId: "LT-1", customerId: "cus-live-t1", status: "held" }).run();
  db.insert(schema.focusSignals).values({ id: "lfs-1", personId: "chiew", tabId: "tab-l", surface: "workbench", world: "ewallet", kind: "chat_focus", chatId: "L-T1", at: new Date().toISOString(), receivedAt: new Date().toISOString() }).run();
}
const liveSnapshot = () => {
  const db = app.ctx.db;
  return {
    customer: db.select().from(schema.customers).where(eq(schema.customers.id, "cus-live-t1")).all(),
    chat: db.select().from(schema.chats).where(eq(schema.chats.id, "L-T1")).all(),
    messages: db.select().from(schema.messages).where(eq(schema.messages.chatId, "L-T1")).all(),
    tickets: db.select().from(schema.tickets).where(eq(schema.tickets.id, "LT-1")).all(),
    contacts: db.select().from(schema.contacts).where(eq(schema.contacts.id, "LC-1")).all(),
    surveys: db.select().from(schema.surveys).where(eq(schema.surveys.id, "LS-1")).all(),
    signals: db.select().from(schema.focusSignals).where(eq(schema.focusSignals.world, "ewallet")).all(),
  };
};

describe("Demo Control Center routes: who may call them", () => {
  useApp();

  it("answers 401 on every route without a session, and writes no demo audit row", async () => {
    for (const r of ROUTES) {
      const res = await app.inject({ method: r.method, url: r.url, payload: r.payload as object | undefined, headers: ANONYMOUS });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
    expect(app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action.startsWith("demo."))).toEqual([]);
  });

  it("answers 403 on every route to a person without demo.control, and 200 to a Team Lead who has it", async () => {
    const aisyah = await signIn(app, "aisyah");
    for (const r of ROUTES) {
      const res = await app.inject({ method: r.method, url: r.url, payload: r.payload as object | undefined, headers: bearer(aisyah) });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
      expect(res.json().error).toBe("Only a presenter can use the Demo Control Center");
    }
    const rina = await signIn(app, "rina");
    expect((await get("/v1/demo/scenario-sets", rina)).statusCode).toBe(200);
    expect(audits("demo.reset")).toEqual([]);
  });

  it("answers 400 to invalid input once the caller may use the screen", async () => {
    const bad: { method: "GET" | "POST"; url: string; payload?: unknown }[] = [
      { method: "POST", url: "/v1/demo/run", payload: {} },
      { method: "POST", url: "/v1/demo/run", payload: { setId: "everything" } },
      { method: "POST", url: "/v1/demo/customer-message", payload: { chatId: "C-1001", text: "" } },
      { method: "POST", url: "/v1/demo/customer-message", payload: { chatId: "C-1001", text: "x".repeat(4001) } },
      { method: "POST", url: "/v1/demo/customer-message", payload: { text: "Hello" } },
      { method: "GET", url: "/v1/demo/events?limit=0" },
      { method: "GET", url: "/v1/demo/events?limit=501" },
      { method: "GET", url: `/v1/demo/events?after=${"a".repeat(121)}` },
    ];
    for (const r of bad) {
      const res = await app.inject({ method: r.method, url: r.url, payload: r.payload as object | undefined, headers: bearer(token) });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(400);
    }
    expect(audits("demo.reset")).toEqual([]);
  });
});

describe("Demo Control Center routes: Simulator only", () => {
  useApp({ LIVE_PRODUCTION_ENABLED: "true" });

  it("answers 403 on every route to a Live session", async () => {
    const live = app.ctx.sessions.create("chiew", "production", "ewallet").token;
    for (const r of ROUTES) {
      const res = await app.inject({ method: r.method, url: r.url, payload: r.payload as object | undefined, headers: bearer(live) });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
    }
    expect(audits("demo.reset")).toEqual([]);
    expect((await get("/v1/demo/run")).statusCode).toBe(200); // the Simulator session still works
  });
});

describe("Demo Control Center: sets and run state", () => {
  useApp();

  it("lists the four sets with their customers' masked names, and no run before the first set", async () => {
    const sets = DemoScenarioSets.parse((await get("/v1/demo/scenario-sets")).json()).sets;
    expect(sets.map((s) => [s.id, s.title])).toEqual([["email", "Scenario A · Email"], ["live_chat", "Scenario B · Live Chat"], ["whatsapp", "Scenario C · WhatsApp"], ["complex", "Scenario D · Complex Issue"]]);
    for (const s of sets) for (const c of s.scenarios) expect(c.customerName).toBe(scenario(c.scenarioId).customer.maskedName);
    expect(sets.find((s) => s.id === "complex")!.scenarios).toEqual([expect.objectContaining({ scenarioId: "mei-ling-wifi", channel: "whatsapp" })]);

    const run = DemoRunState.parse((await get("/v1/demo/run")).json());
    expect(run).toMatchObject({ setId: null, startedAt: null, resetSec: null, run: 0 });
    expect(run.chats.every((c) => !c.inSet && c.order === null)).toBe(true);
    expect(run.chats.find((c) => c.scenarioId === "nadia-roaming")).toMatchObject({ chatId: "C-1001", channel: "whatsapp", pulseCheck: true });
  });

  it("gives a started set its channels, arrival order and fresh chat ids", async () => {
    const run = await start("email");
    expect(run).toMatchObject({ setId: "email", run: 1 });
    expect(run.resetSec).toBeGreaterThanOrEqual(0);
    const inSet = run.chats.filter((c) => c.inSet);
    expect(inSet.map((c) => [c.scenarioId, c.chatId, c.channel, c.order, c.pulseCheck])).toEqual([
      ["mei-ling-wifi", "C-1102", "email", 0, false],
      ["priya-plan", "C-1104", "email", 1, false],
      ["arjun-itemised-bill", "C-1105", "email", 2, false],
    ]);
    // Not in the set: each keeps its own channel.
    expect(run.chats.find((c) => c.scenarioId === "nadia-roaming")).toMatchObject({ chatId: "C-1101", channel: "whatsapp", inSet: false });
    expect(DemoRunState.parse((await get("/v1/demo/run")).json())).toEqual(run);
  });
});

describe("Demo Control Center reset", () => {
  useApp({ AIRIS_AUTO_DELAY_MS: 0 });

  it("brings the Simulator world back to the pnpm db:reset start state, keeping settings", async () => {
    // Play some of the scripted run: Nadia arrives, a survey is answered, a ticket and a focus signal are added, a setting changes.
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1001", "Hi, I'm going to Tokyo.", "t-nadia-0");
    const db = app.ctx.db;
    expect(db.select().from(schema.chats).all().map((c) => c.id)).toEqual(["C-1001"]);
    db.update(schema.surveys).set({ status: "replied", score: 2 }).run();
    db.insert(schema.tickets).values({ id: "DEMO-999001", customerId: "cus-nadia", status: "open", category: "Roaming", assignedTo: "chiew", openedAt: "2026-12-10", closedAt: null }).run();
    db.insert(schema.focusSignals).values({ id: "fs-t1", personId: "chiew", tabId: "tab-1", surface: "workbench", world: "telco", kind: "chat_focus", chatId: "C-1001", at: new Date().toISOString(), receivedAt: new Date().toISOString() }).run();
    db.insert(schema.settings).values({ key: "blinkEnabled", value: "false" }).onConflictDoUpdate({ target: schema.settings.key, set: { value: "false" } }).run();

    await start("live_chat");

    const fresh = freshDb().db;
    for (const t of [schema.tickets, schema.contacts, schema.surveys, schema.evaluations, schema.reviews, schema.reviewFollowups, schema.customers, schema.goldCases, schema.playbooks]) {
      expect(rows(db.select().from(t).all() as { id: string }[])).toEqual(rows(fresh.select().from(t).all() as { id: string }[]));
    }
    expect(db.select().from(schema.chats).all()).toEqual([]);
    expect(db.select().from(schema.messages).all()).toEqual([]);
    expect(db.select().from(schema.focusSignals).all()).toEqual([]);
    const agents = (d: typeof db) => rows(d.select().from(schema.agents).all()).map(({ statusSince: _s, ...a }) => a);
    expect(agents(db)).toEqual(agents(fresh));
    expect(db.select().from(schema.settings).where(eq(schema.settings.key, "blinkEnabled")).get()?.value).toBe("false");
    for (const s of fresh.select().from(schema.settings).all()) expect(db.select().from(schema.settings).where(eq(schema.settings.key, s.key)).get()).toBeDefined();
  });

  it("audits demo.reset and demo.run_started, and sets the agent Offline before the run starts", async () => {
    const seen: Event[] = [];
    app.ctx.bus.subscribe((e) => seen.push(e));
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1001", "Hi", "t-nadia-0");
    const run = await start("whatsapp");

    const reset = audits("demo.reset");
    expect(reset).toHaveLength(1);
    const p = JSON.parse(reset[0].payload!);
    expect(p).toMatchObject({ run: 1, agentsOffline: ["chiew"], cleared: expect.objectContaining({ chats: 1, messages: expect.any(Number) }), restored: expect.objectContaining({ tickets: expect.any(Number), surveys: 4, contacts: 8, evaluations: 6 }) });
    expect(p.cleared.messages).toBeGreaterThan(0);
    expect(p.resetSec).toBe(run.resetSec);
    expect(reset[0].target).toBe("telco");
    expect(reset[0].actor).toBe("chiew");
    const started = audits("demo.run_started");
    expect(started.map((a) => JSON.parse(a.payload!))).toEqual([{ setId: "whatsapp", run: 1, startedAt: run.startedAt }]);
    const offline = audits("agent.status_changed").map((a) => JSON.parse(a.payload!)).filter((x) => x.reason === "demo_reset");
    expect(offline).toEqual([{ from: "available", to: "offline", assignedChatIds: [], reason: "demo_reset" }]);
    expect(app.ctx.db.select().from(schema.agents).where(eq(schema.agents.id, "chiew")).get()!.status).toBe("offline");

    const off = seen.findIndex((e) => e.type === "agent.status_changed" && e.status === "offline");
    const begun = seen.findIndex((e) => e.type === "demo.run_started");
    expect(off).toBeGreaterThanOrEqual(0);
    expect(begun).toBeGreaterThan(off);
    expect(seen[begun]).toEqual({ type: "demo.run_started", setId: "whatsapp", startedAt: run.startedAt });
  });

  it("never deletes from the append-only tables and leaves every Live row as it was", async () => {
    addLiveRows();
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1001", "Hi", "t-nadia-0");
    const live = liveSnapshot();
    const tables = ["audit_events", "ai_usage", "wa_service_messages", "reply_interventions"];
    const before = Object.fromEntries(tables.map((t) => [t, count(t)]));
    const auditIds = app.ctx.db.select({ id: schema.auditEvents.id }).from(schema.auditEvents).all().map((a) => a.id);

    await start("email");
    await start("complex");

    for (const t of tables.slice(1)) expect(count(t), t).toBe(before[t]);
    expect(count("audit_events")).toBeGreaterThan(before.audit_events);
    const after = new Set(app.ctx.db.select({ id: schema.auditEvents.id }).from(schema.auditEvents).all().map((a) => a.id));
    expect(auditIds.filter((id) => !after.has(id))).toEqual([]);
    expect(liveSnapshot()).toEqual(live);
  });

  it("plays each run from the start under fresh chat ids, however often it is reset", async () => {
    await start("whatsapp");
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1101", "Hi, I'm flying to Tokyo.", "sim-C-1101-0-0");
    const chat1 = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1101")).get()!;
    expect(chat1).toMatchObject({ channel: "whatsapp", scenarioId: "nadia-roaming", agentId: "chiew" });
    const greeting = (id: string) => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, id)).all().filter((m) => m.sender === "airis");
    const firstRun = greeting("C-1101").map((m) => m.text);
    expect(firstRun.length).toBeGreaterThan(0);

    await start("whatsapp");
    expect(app.ctx.db.select().from(schema.chats).all()).toEqual([]);
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1201", "Hi, I'm flying to Tokyo.", "sim-C-1201-0-0");
    const chat2 = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1201")).get()!;
    expect(chat2).toMatchObject({ channel: "whatsapp", scenarioId: "nadia-roaming", agentId: "chiew" });
    // The same opening as the first run: the Pulse Check greeting again, from step 0.
    expect(greeting("C-1201").map((m) => m.text)).toEqual(firstRun);
    expect(chat2.step).toBe(chat1.step);
    expect(readDemoRun(app.ctx.db)?.run).toBe(2);
  });

  it("never hands out an evaluation id that an earlier run used", async () => {
    const db = app.ctx.db;
    const seeded = db.select().from(schema.evaluations).get()!;
    db.insert(schema.evaluations).values({ ...seeded, id: "EV-89077" }).run();
    await start("email");
    expect(db.select().from(schema.evaluations).where(eq(schema.evaluations.id, "EV-89077")).get()).toBeUndefined();
    expect(readDemoRun(db)?.evaluationFloor).toBe(89077);
    expect(nextEvaluationId(app.ctx)).toBe("EV-89078");
  });
});

describe("Demo Control Center: the presenter writes as the customer", () => {
  useApp({ AIRIS_AUTO_DELAY_MS: 0 });

  it("sends through the chat's own channel on WhatsApp, Live Chat and Email, and audits the length only", async () => {
    await start("whatsapp");
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1101", "Hi", "sim-C-1101-0-0");
    await customerSays("priya-plan", "live_chat", "C-1104", "Hi, about my plan", "sim-C-1104-0-0");
    await customerSays("arjun-itemised-bill", "email", "C-1105", "Please send an itemised bill.", "sim-C-1105-0-0");

    for (const [chatId, channel] of [["C-1101", "whatsapp"], ["C-1104", "live_chat"], ["C-1105", "email"]] as const) {
      const text = `Typed by the presenter on ${channel}`;
      const r = await post("/v1/demo/customer-message", { chatId, text });
      expect(r.statusCode, chatId).toBe(200);
      const body = DemoCustomerMessageResponse.parse(r.json());
      expect(body).toMatchObject({ chatId, channel });
      expect(r.headers["x-correlation-id"]).toBe(body.correlationId);
      await app.ctx.engine.settled();
      const msg = app.ctx.db.select().from(schema.messages).where(eq(schema.messages.id, body.messageId)).get()!;
      expect(msg).toMatchObject({ chatId, sender: "customer", text });
      const received = audits("webhook.message_received").find((a) => JSON.parse(a.payload!).messageId === body.messageId)!;
      expect(received).toMatchObject({ actor: `channel:${channel}`, target: chatId });
      const own = audits("demo.customer_message").find((a) => a.target === chatId)!;
      expect(JSON.parse(own.payload!)).toEqual({ chatId, channel, messageId: body.messageId, length: text.length, correlationId: body.correlationId });
      expect(own.payload).not.toContain("presenter");
    }
  });

  it("answers 409 for an ended chat and 404 for an unknown or Live chat", async () => {
    addLiveRows();
    await start("whatsapp");
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1101", "Hi", "sim-C-1101-0-0");
    app.ctx.db.update(schema.chats).set({ section: "ended" }).where(eq(schema.chats.id, "C-1101")).run();
    expect((await post("/v1/demo/customer-message", { chatId: "C-1101", text: "Hello?" })).statusCode).toBe(409);
    expect((await post("/v1/demo/customer-message", { chatId: "C-9999", text: "Hello?" })).statusCode).toBe(404);
    expect((await post("/v1/demo/customer-message", { chatId: "L-T1", text: "Hello?" })).statusCode).toBe(404);
    expect((await get("/v1/demo/chats/L-T1")).statusCode).toBe(404);
    expect(app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, "L-T1")).all()).toHaveLength(1);
    expect(audits("demo.customer_message")).toEqual([]);
  });
});

describe("Demo Control Center: chat view and the Email Pulse Check", () => {
  useApp({ AIRIS_AUTO_DELAY_MS: 0 });

  it("shows only what the customer saw, with the chat's state", async () => {
    await start("whatsapp");
    await available();
    const nadia = scenario("nadia-roaming");
    const first = nadia.steps[0].customerReplies![0].text;
    await customerSays("nadia-roaming", "whatsapp", "C-1101", first, "sim-C-1101-0-0");
    const v = DemoChatView.parse((await get("/v1/demo/chats/C-1101")).json());
    expect(v.state).toMatchObject({ chatId: "C-1101", channel: "whatsapp", agentName: "Chiew", customerName: nadia.customer.maskedName });
    expect(v.state.sectionLabel).not.toBe("");
    expect(v.transcript[0]).toMatchObject({ side: "customer", author: "Customer", text: first });
    expect(v.transcript.some((l) => l.side === "company" && l.author === "Airis")).toBe(true);
    expect(v.emailSubject).toBeNull();
    expect((await get("/v1/demo/chats/C-9999")).statusCode).toBe(404);
  });

  it("gives the presenter the effort of a queued chat, which the agent's own Monitoring scope does not show", async () => {
    await start("whatsapp");
    // Nobody is Available: the customer waits in the queue with no agent.
    await customerSays("nadia-roaming", "whatsapp", "C-1101", "Hi", "sim-C-1101-0-0");
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1101")).get()?.agentId).toBeNull();
    const v = DemoChatView.parse((await get("/v1/demo/chats/C-1101")).json());
    expect(v.effort).toMatchObject({ chatId: "C-1101", agentId: null });
    expect(v.effort.waits.some((w) => w.party === "queue")).toBe(true);
    expect((await get("/v1/monitoring/chats/C-1101")).statusCode).toBe(403);
  });

  it("skips the Pulse Check step on Email and gives the email subject", async () => {
    await start("email");
    await available();
    const mei = scenario("mei-ling-wifi");
    const email = mei.greetingByChannel!.email![0].text;
    await customerSays("mei-ling-wifi", "email", "C-1102", email, "sim-C-1102-0-0");
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "C-1102")).get()!;
    expect(chat).toMatchObject({ channel: "email", scenarioId: "mei-ling-wifi", agentId: "chiew" });
    const skipped = audits("airis.step_run").map((a) => JSON.parse(a.payload!)).filter((p) => p.skipped === "no_pulse_check");
    expect(skipped).toEqual([expect.objectContaining({ step: 1, channel: "email" })]);
    const airis = app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, "C-1102")).all().filter((m) => m.sender === "airis");
    expect(airis.filter((m) => /Pulse Check/i.test(m.tag ?? ""))).toEqual([]);
    const v = DemoChatView.parse((await get("/v1/demo/chats/C-1102")).json());
    expect(v.emailSubject).toBe(mei.email!.subject);
    expect(v.transcript[0]).toMatchObject({ side: "customer", text: email });
    expect(v.state.sendPausedUntil).toBeNull();
  });
});

describe("Demo Control Center event stream", () => {
  useApp({ AIRIS_AUTO_DELAY_MS: 0 });

  it("labels each event with the YAML category, in sentence case, newest first", async () => {
    await start("whatsapp");
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1101", "Hi", "sim-C-1101-0-0");
    const { events, lastId } = DemoEvents.parse((await get("/v1/demo/events")).json());
    expect(lastId).toBe(events[0].id);
    const byAction = (a: string) => events.find((e) => e.action === a)!;
    expect(byAction("demo.reset")).toMatchObject({ category: "system", actor: "Chiew" });
    expect(byAction("demo.reset").summary).toMatch(/^Simulator world reset in [\d.]+ s$/);
    expect(byAction("demo.run_started")).toMatchObject({ category: "system", summary: "Scenario set started: Scenario C · WhatsApp" });
    expect(byAction("webhook.message_received")).toMatchObject({ category: "channel", actor: "WhatsApp", chatId: "C-1101", summary: "Customer message received by WhatsApp" });
    expect(byAction("agent.status_changed")).toMatchObject({ category: "agent" });
    for (const e of events) expect(e.summary[0], e.action).toBe(e.summary[0].toUpperCase());
    const times = events.map((e) => e.at);
    expect([...times].sort().reverse()).toEqual(times);
    // The stream starts at the run: nothing from before the reset.
    expect(events.every((e) => e.at >= readDemoRun(app.ctx.db)!.startedAt)).toBe(true);
  });

  it("never shows typed text, masked values or Live rows", async () => {
    addLiveRows();
    await start("whatsapp");
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1101", "Hi", "sim-C-1101-0-0");
    const db = app.ctx.db;
    writeAudit(db, { actor: "chiew", action: "chat.message_sent", target: "C-1101", payload: { chatId: "C-1101", text: "Secret words typed by the agent" } });
    writeAudit(db, { actor: "chiew", action: "chat.field_revealed", target: "C-1101", payload: { field: "nric", value: "900101-18-5555" } });
    writeAudit(db, { actor: "chiew", action: "chat.waiting_set", target: "C-1101", payload: { waitingOn: "customer 0120001234" } });
    writeAudit(db, { actor: "chiew", action: "chat.message_sent", target: "L-T1", payload: { chatId: "L-T1" } });
    writeAudit(db, { actor: "live", action: "live.customer_arrived", target: "cus-live-t1", payload: {} });
    writeAudit(db, { actor: "chiew", action: "chat.closed", target: "C-1101", payload: { world: "ewallet", reason: "resolved" } });
    const { events } = DemoEvents.parse((await get("/v1/demo/events?limit=500")).json());
    const text = JSON.stringify(events);
    for (const leak of ["Secret words", "5555", "900101", "0120001234", "L-T1", "cus-live", "live.customer_arrived"]) expect(text, leak).not.toContain(leak);
    expect(events.find((e) => e.action === "chat.field_revealed")!.summary).toBe("Agent revealed the NRIC for 3 seconds");
    expect(events.find((e) => e.action === "chat.message_sent")!.summary).toBe("Agent reply delivered");
    expect(events.find((e) => e.action === "chat.waiting_set")!.summary).toBe("Chat waiting set"); // the unsafe value falls back to the action
    expect(events.some((e) => e.action === "chat.closed")).toBe(false);
  });

  it("shows AI calls with their latency and correlation id, and pages after a cursor", async () => {
    await start("whatsapp");
    await available();
    await customerSays("nadia-roaming", "whatsapp", "C-1101", "Hi", "sim-C-1101-0-0");
    const first = DemoEvents.parse((await get("/v1/demo/events")).json());
    const db = app.ctx.db;
    const at = new Date().toISOString();
    const usage = { evaluationId: null, provider: "mock", model: "mock", transcriptionMin: 0, chatId: "C-1101", at };
    db.insert(schema.aiUsage).values({ ...usage, id: "use-t-1", task: "message_check", tokensIn: 1200, tokensOut: 30, costRm: 0.001, correlationId: "corr-test-0001", latencyMs: 140 }).run();
    db.insert(schema.aiUsage).values({ ...usage, id: "use-t-2", task: "suggest_reply", tokensIn: 10, tokensOut: 5, costRm: 0 }).run();
    writeAudit(db, { actor: "airis", action: "ai.call", target: "C-1101", payload: { task: "suggest_reply", latencyMs: 77 } });
    db.insert(schema.aiUsage).values({ ...usage, id: "use-t-3", task: "emotion", tokensIn: 0, tokensOut: 0, costRm: 0, cacheHit: true }).run();

    const next = DemoEvents.parse((await get(`/v1/demo/events?after=${first.lastId}`)).json());
    expect(next.events.map((e) => e.id)).toEqual(["use-t-3", "use-t-2", "use-t-1"]);
    expect(next.events[2]).toMatchObject({ category: "ai", action: "message_check", actor: "Airis", chatId: "C-1101", correlationId: "corr-test-0001", latencyMs: 140, summary: "Message check: 1,200 tokens in, 30 out, RM 0.0010" });
    expect(next.events[1]).toMatchObject({ latencyMs: 77, summary: "Suggested reply: 10 tokens in, 5 out, RM 0.0000" });
    expect(next.events[0]).toMatchObject({ latencyMs: null, summary: "Mood reading answered from the cache, no model call" });
    expect(next.events.some((e) => e.action === "ai.call")).toBe(false);
    expect(next.lastId).toBe("use-t-3");
    const none = DemoEvents.parse((await get(`/v1/demo/events?after=${next.lastId}`)).json());
    expect(none).toEqual({ events: [], lastId: "use-t-3" });
    // A small page with a cursor catches up oldest first.
    const page = DemoEvents.parse((await get(`/v1/demo/events?after=${first.lastId}&limit=1`)).json());
    expect(page.events.map((e) => e.id)).toEqual(["use-t-1"]);
  });
});

describe("Demo Control Center: the simulator plays the set", () => {
  let base: string;
  let sim: ReturnType<typeof createSimulator>;
  beforeEach(async () => {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 20 });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    token = await signIn(app);
    sim = createSimulator({ apiUrl: base, key: () => TEST_SIMULATOR_KEY, log: () => undefined, timings: { arrivalMs: 40, replyMinMs: 60000, replyMaxMs: 60000, gapMs: 5, reconnectMs: 50 } });
    await sim.start();
  });
  afterEach(async () => {
    sim.stop();
    await app.close();
  });

  const http = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...bearer(token) }, body: JSON.stringify(body) });
  const chatsNow = () => app.ctx.db.select().from(schema.chats).all();
  const firstCustomerText = (id: string) => app.ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, id)).all().find((m) => m.sender === "customer")?.text;

  it("plays Scenario A by email, then Scenario D with Mei Ling alone on WhatsApp", async () => {
    expect((await http("/v1/demo/run", { setId: "email" })).status).toBe(200);
    await until(() => sim.status().run === 1 && sim.status().setId === "email", 8000, "the simulator to read run 1");
    expect((await http("/v1/agents/chiew/status", { status: "available" })).status).toBe(200);
    await until(() => ["C-1102", "C-1104", "C-1105"].every((id) => sim.status().arrived.includes(id)) && chatsNow().length === 3, 8000, "the three email customers");
    expect(chatsNow().map((c) => [c.id, c.channel]).sort()).toEqual([["C-1102", "email"], ["C-1104", "email"], ["C-1105", "email"]]);
    expect(firstCustomerText("C-1102")).toBe(scenario("mei-ling-wifi").greetingByChannel!.email![0].text);
    expect(firstCustomerText("C-1104")).toBe(scenario("priya-plan").greetingByChannel!.email![0].text);
    expect(firstCustomerText("C-1105")).toBe(scenario("arjun-itemised-bill").steps[0].customerReplies![0].text);
    expect(sim.status().arrived).not.toContain("C-1101");

    expect((await http("/v1/demo/run", { setId: "complex" })).status).toBe(200);
    await until(() => sim.status().run === 2 && sim.status().setId === "complex", 8000, "the simulator to read run 2");
    expect(sim.status().arrived).toEqual([]);
    expect(chatsNow()).toEqual([]);
    expect((await http("/v1/agents/chiew/status", { status: "available" })).status).toBe(200);
    await until(() => sim.status().arrived.includes("C-1202") && chatsNow().length === 1, 8000, "Mei Ling on WhatsApp");
    await sleep(300);
    expect(sim.status().arrived).toEqual(["C-1202"]);
    expect(chatsNow().map((c) => [c.id, c.channel, c.scenarioId])).toEqual([["C-1202", "whatsapp", "mei-ling-wifi"]]);
    expect(firstCustomerText("C-1202")).toBe(scenario("mei-ling-wifi").steps[0].customerReplies![0].text);
  });
});
