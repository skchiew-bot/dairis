import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { ActivitySettings, ChatAuditTrail, ChatDetail, InteractionEffortDetail, MonitoringOverview, PostActivitySignalsResponse, type Event, type FocusSignalKind } from "@dairis/contracts";
import { makeTestApp, ANONYMOUS } from "./testing.js";
import { tick } from "./chats/scheduler.js";
import { getChatDetail } from "./chats/views.js";
import { stateOf } from "./airis/state.js";
import { personById } from "./gold/people.js";
import { assessStruggleChanges, interactionDetail, monitoringOverview, recordSignals } from "./activity/service.js";
import type { App } from "./app.js";

/** Agent Activity routes, Agent Monitoring and struggle changes (docs/agent-activity.md sections 3 to 5, 8 and 9). */

let app: App;
let events: Event[];
beforeEach(async () => {
  app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
  events = [];
  app.ctx.bus.subscribe((e) => events.push(e));
});
afterEach(async () => {
  await app.close();
});

const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const when = (sec: number) => new Date(T0 + sec * 1000);
/** Real time `sec` seconds ago, for the routes (they clamp to the real clock). */
const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();

const db = () => app.ctx.db;
function mkChat(id: string, customerId: string, o: { agentId?: string | null; section?: "pulse" | "active" | "warm" | "ended"; world?: "telco" | "ewallet"; emotion?: string | null; createdAt?: string; state?: Record<string, unknown> } = {}) {
  db()
    .insert(schema.chats)
    .values({ id, customerId, agentId: o.agentId === undefined ? "chiew" : o.agentId, scenarioId: "adhoc", world: o.world ?? "telco", section: o.section ?? "active", step: 0, verified: false, emotion: o.emotion ?? null, closeReason: null, caseAction: null, state: JSON.stringify(o.state ?? {}), createdAt: o.createdAt ?? at(0) })
    .run();
}
let n = 0;
const msg = (chatId: string, sender: "customer" | "agent" | "airis", iso: string) => db().insert(schema.messages).values({ id: `m-${++n}`, chatId, sender, text: "…", tag: null, checkResult: null, sentAt: iso }).run();
const auditRow = (actor: string, action: string, target: string, iso: string, payload: Record<string, unknown> = {}) => db().insert(schema.auditEvents).values({ id: `a-${++n}`, actor, action, target, payload: JSON.stringify(payload), at: iso }).run();
const signalRow = (personId: string, tabId: string, surface: "workbench" | "monitoring", kind: FocusSignalKind, chatId: string | null, sec: number) =>
  db().insert(schema.focusSignals).values({ id: `s-${++n}`, personId, tabId, surface, world: "telco", kind, chatId, at: at(sec), receivedAt: at(sec) }).run();
const audits = (action: string) => db().select().from(schema.auditEvents).all().filter((a) => a.action === action);
const signals = () => db().select().from(schema.focusSignals).all();

async function signIn(id: string) {
  const r = await app.inject({ method: "POST", url: "/v1/auth/demo", payload: { mode: "simulator", agentId: id } });
  const headers = { authorization: `Bearer ${(r.json() as { token: string }).token}` };
  return {
    get: (url: string) => app.inject({ method: "GET", url, headers }),
    post: (url: string, payload: unknown) => app.inject({ method: "POST", url, headers, payload: payload as object }),
    raw: (url: string, body: string, type: string) => app.inject({ method: "POST", url, headers: { ...headers, "content-type": type }, payload: body }),
  };
}
const batch = (sigs: Array<{ kind: FocusSignalKind; chatId: string | null; at: string }>, o: { tabId?: string; surface?: "workbench" | "monitoring" } = {}) => ({ tabId: o.tabId ?? "tab-12345678", surface: o.surface ?? "workbench", signals: sigs });
/** Settings changes need settings.manage: Rina (Team Lead) makes them. */
async function putSettings(payload: unknown, as = "rina") {
  const r = await app.inject({ method: "POST", url: "/v1/auth/demo", payload: { mode: "simulator", agentId: as } });
  const headers = { authorization: `Bearer ${(r.json() as { token: string }).token}` };
  return app.inject({ method: "PUT", url: "/v1/settings/activity", headers, payload: payload as object });
}

describe("POST /v1/activity/signals", () => {
  it("401 without a session, and nothing is stored", async () => {
    const r = await app.inject({ method: "POST", url: "/v1/activity/signals", payload: batch([{ kind: "heartbeat", chatId: null, at: ago(1) }]), headers: ANONYMOUS });
    expect(r.statusCode).toBe(401);
    expect(signals()).toHaveLength(0);
    expect(audits("activity.signals_recorded")).toHaveLength(0);
  });

  it("400 for a bad batch", async () => {
    const chiew = await signIn("chiew");
    expect((await chiew.post("/v1/activity/signals", { tabId: "short", surface: "workbench", signals: [{ kind: "heartbeat", chatId: null, at: ago(1) }] })).statusCode).toBe(400);
    expect((await chiew.post("/v1/activity/signals", batch([{ kind: "keystroke" as FocusSignalKind, chatId: null, at: ago(1) }]))).statusCode).toBe(400);
    expect((await chiew.post("/v1/activity/signals", batch([]))).statusCode).toBe(400);
  });

  it("stores the signals and writes one audit row per batch with counts only, never content", async () => {
    mkChat("T-1", "cus-nadia");
    const chiew = await signIn("chiew");
    const r = await chiew.post("/v1/activity/signals", batch([{ kind: "chat_selected", chatId: "T-1", at: ago(4) }, { kind: "input", chatId: "T-1", at: ago(3) }, { kind: "compose_start", chatId: "T-1", at: ago(2) }]));
    expect(r.statusCode).toBe(200);
    expect(PostActivitySignalsResponse.parse(r.json())).toEqual({ accepted: 3, dropped: 0 });
    await chiew.post("/v1/activity/signals", batch([{ kind: "heartbeat", chatId: "T-1", at: ago(1) }]));
    const rows = signals();
    expect(rows.map((s) => s.kind)).toEqual(["chat_selected", "input", "compose_start", "heartbeat"]);
    expect(Object.keys(rows[0]).sort()).toEqual(["at", "chatId", "id", "kind", "personId", "receivedAt", "surface", "tabId", "world"]);
    expect(rows[0]).toMatchObject({ personId: "chiew", tabId: "tab-12345678", surface: "workbench", world: "telco", chatId: "T-1" });
    const recorded = audits("activity.signals_recorded");
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ actor: "chiew", target: "chiew" });
    expect(JSON.parse(recorded[0].payload!)).toEqual({ surface: "workbench", accepted: 3, dropped: 0, kinds: { chat_selected: 1, input: 1, compose_start: 1 } });
  });

  it("drops signals on a chat of the other world or an unknown chat", async () => {
    mkChat("T-1", "cus-nadia");
    db().insert(schema.customers).values({ id: "cus-live-0001", nameMasked: "S••• K.", nameFull: "Siti Kamal", nricMasked: "900101-18-••••", nricFull: "900101-18-4321", phoneMasked: "+60 12-••• 4321", phoneFull: "+60 12-000 4321", account: "Sutera Pay" }).run();
    mkChat("L-1", "cus-live-0001", { world: "ewallet" });
    const chiew = await signIn("chiew");
    const r = await chiew.post("/v1/activity/signals", batch([{ kind: "chat_selected", chatId: "T-1", at: ago(3) }, { kind: "chat_selected", chatId: "L-1", at: ago(2) }, { kind: "chat_selected", chatId: "NOPE", at: ago(2) }, { kind: "chat_cleared", chatId: null, at: ago(1) }]));
    expect(r.json()).toEqual({ accepted: 2, dropped: 2 });
    expect(signals().map((s) => s.chatId)).toEqual(["T-1", null]);
    expect(JSON.parse(audits("activity.signals_recorded")[0].payload!)).toMatchObject({ accepted: 2, dropped: 2 });
  });

  it("clamps times: never in the future, at most 10 minutes old, never before the tab's previous signal", async () => {
    const chiew = await signIn("chiew");
    const before = Date.now();
    await chiew.post("/v1/activity/signals", batch([{ kind: "heartbeat", chatId: null, at: ago(60 * 20) }, { kind: "heartbeat", chatId: null, at: new Date(Date.now() + 3600_000).toISOString() }]));
    const after = Date.now();
    const [old, future] = signals().map((s) => Date.parse(s.at));
    expect(old).toBeGreaterThanOrEqual(before - 600_000);
    expect(old).toBeLessThanOrEqual(after - 600_000 + 1);
    expect(future).toBeLessThanOrEqual(after);
    // The next batch says 5 minutes ago, before the tab's previous signal: it is stored at that previous time.
    await chiew.post("/v1/activity/signals", batch([{ kind: "heartbeat", chatId: null, at: ago(300) }]));
    expect(Date.parse(signals()[2].at)).toBe(future);
    // Another tab has its own order.
    await chiew.post("/v1/activity/signals", batch([{ kind: "heartbeat", chatId: null, at: ago(300) }], { tabId: "tab-87654321" }));
    expect(Date.parse(signals()[3].at)).toBeLessThan(future - 200_000);
  });

  it("drops everything while tracking is off: nothing stored, no audit row, no event", async () => {
    mkChat("T-1", "cus-nadia");
    expect((await putSettings({ trackingEnabled: false })).statusCode).toBe(200);
    const chiew = await signIn("chiew");
    events.length = 0;
    const r = await chiew.post("/v1/activity/signals", batch([{ kind: "chat_selected", chatId: "T-1", at: ago(2) }, { kind: "input", chatId: "T-1", at: ago(1) }]));
    expect(r.json()).toEqual({ accepted: 0, dropped: 2 });
    expect(signals()).toHaveLength(0);
    expect(audits("activity.signals_recorded")).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it("publishes activity.updated at most once per 2 seconds per person", async () => {
    const chiew = await signIn("chiew");
    const rina = await signIn("rina");
    await chiew.post("/v1/activity/signals", batch([{ kind: "heartbeat", chatId: null, at: ago(2) }]));
    await chiew.post("/v1/activity/signals", batch([{ kind: "heartbeat", chatId: null, at: ago(1) }]));
    await rina.post("/v1/activity/signals", batch([{ kind: "heartbeat", chatId: null, at: ago(1) }], { tabId: "tab-rina-0001", surface: "monitoring" }));
    expect(events.filter((e) => e.type === "activity.updated")).toEqual([{ type: "activity.updated", personId: "chiew" }, { type: "activity.updated", personId: "rina" }]);
    await recordSignals(app.ctx, "chiew", "telco", batch([{ kind: "heartbeat", chatId: null, at: new Date(Date.now() + 2500).toISOString() }]), new Date(Date.now() + 2500));
    expect(events.filter((e) => e.type === "activity.updated")).toHaveLength(3);
  });

  it("reads a sendBeacon batch sent as text/plain", async () => {
    const chiew = await signIn("chiew");
    const r = await chiew.raw("/v1/activity/signals", JSON.stringify(batch([{ kind: "app_hidden", chatId: null, at: ago(1) }])), "text/plain");
    expect(r.json()).toEqual({ accepted: 1, dropped: 0 });
  });

  it("re-assesses the chats a batch touched: returns without replying on an upset customer's chat is a watch", async () => {
    mkChat("T-6", "cus-priya", { emotion: "Angry", createdAt: ago(200) });
    msg("T-6", "customer", ago(100));
    const chiew = await signIn("chiew");
    events.length = 0;
    await chiew.post("/v1/activity/signals", batch([
      { kind: "chat_selected", chatId: "T-6", at: ago(60) },
      { kind: "chat_cleared", chatId: null, at: ago(50) },
      { kind: "chat_selected", chatId: "T-6", at: ago(40) },
      { kind: "chat_cleared", chatId: null, at: ago(30) },
      { kind: "chat_selected", chatId: "T-6", at: ago(20) },
    ]));
    expect(events.filter((e) => e.type === "airis.struggle_changed")).toEqual([{ type: "airis.struggle_changed", chatId: "T-6", agentId: "chiew", level: "watch", likelyCause: null }]);
    expect(audits("airis.struggle_changed")).toHaveLength(1);
    const detail = ChatDetail.parse((await chiew.get("/v1/chats/T-6")).json());
    expect(detail.struggle).toMatchObject({ level: "watch", agentNudge: "Airis can help: open the Agent Brief for similar cases, or ask your Team Lead." });
    expect(detail.struggle!.signals.map((s) => s.code)).toEqual(["returns_without_reply", "negative_mood"]);
  });
});

describe("struggle level changes", () => {
  /** An upset customer and two drafts Message Check held back: a watch. */
  function watchChat() {
    mkChat("T-1", "cus-nadia", { emotion: "Angry" });
    msg("T-1", "customer", at(0));
    auditRow("chiew", "chat.message_blocked", "T-1", at(10));
    auditRow("chiew", "chat.next_step_flagged", "T-1", at(20));
  }

  it("is audited once and published once per change, with its signals, cause, thresholds and rule version", async () => {
    watchChat();
    await tick(app.ctx, when(60));
    await tick(app.ctx, when(61));
    const rows = audits("airis.struggle_changed");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: "airis", target: "T-1" });
    const payload = JSON.parse(rows[0].payload!);
    expect(payload).toEqual({ level: "watch", from: "none", likelyCause: "competency_gap", agentId: "chiew", signals: ["blocked_drafts", "negative_mood"], ruleVersion: 2, thresholds: app.ctx.scenarios.agentActivity.struggle.thresholds });
    expect(events.filter((e) => e.type === "airis.struggle_changed")).toEqual([{ type: "airis.struggle_changed", chatId: "T-1", agentId: "chiew", level: "watch", likelyCause: "competency_gap" }]);
    expect(stateOf(db().select().from(schema.chats).where(eq(schema.chats.id, "T-1")).get()!).struggle).toEqual({ level: "watch", since: at(60), cause: "competency_gap" });

    // Five minutes on, the customer's wait is critical: three signals agree, so help.
    await tick(app.ctx, when(300));
    expect(audits("airis.struggle_changed").map((a) => JSON.parse(a.payload!).level)).toEqual(["watch", "help"]);
    expect(events.filter((e) => e.type === "airis.struggle_changed").map((e) => (e as { level: string }).level)).toEqual(["watch", "help"]);
  });

  it("shows in the chat Audit Trail with neutral wording and its own rule", async () => {
    watchChat();
    await tick(app.ctx, when(60));
    const trail = ChatAuditTrail.parse((await app.inject("/v1/chats/T-1/audit")).json());
    expect(trail.rows[0]).toMatchObject({ actor: "Airis", decision: "Support Check", checkedBy: "Struggle Rules v2", tone: "info" });
  });

  it("ChatDetail.struggle: the assessment of an open chat, without the nudge when nudges are off, null while tracking is off", async () => {
    watchChat();
    await tick(app.ctx, when(60));
    const s = getChatDetail(app.ctx, "T-1", when(90))!.struggle!;
    expect(s).toMatchObject({ level: "watch", likelyCause: "competency_gap", likelyCauseLabel: "Possible Skills Gap", since: at(60), ruleVersion: 2 });
    expect(s.agentNudge).toBe("Airis can help: open the Agent Brief for similar cases, or ask your Team Lead.");
    expect(s.leadNote).toContain("Chiew");
    await putSettings({ agentNudges: false });
    expect(getChatDetail(app.ctx, "T-1", when(90))!.struggle).toMatchObject({ level: "watch", agentNudge: null });
    await putSettings({ trackingEnabled: false });
    expect(getChatDetail(app.ctx, "T-1", when(90))!.struggle).toBeNull();
    // With tracking off nothing is assessed, so nothing changes level.
    await tick(app.ctx, when(400));
    expect(audits("airis.struggle_changed")).toHaveLength(1);
  });

  it("full slots count as juggling only once every customer in them has waited 2 minutes, never the moment they arrive together", async () => {
    db().update(schema.agents).set({ maxSlots: 3 }).where(eq(schema.agents.id, "chiew")).run();
    for (const [id, cus] of [["S-1", "cus-nadia"], ["S-2", "cus-mei"], ["S-3", "cus-jason"]] as const) {
      mkChat(id, cus, { emotion: "Frustrated" });
      msg(id, "customer", at(0));
    }
    const codes = (sec: number) => getChatDetail(app.ctx, "S-1", when(sec))!.struggle!.signals.map((x) => x.code);
    expect(codes(10)).not.toContain("juggling");
    expect(getChatDetail(app.ctx, "S-1", when(10))!.struggle!.level).toBe("none");
    expect(codes(130)).toContain("juggling");
    expect(getChatDetail(app.ctx, "S-1", when(130))!.struggle!.signals.find((x) => x.code === "juggling")!.evidence).toBe("Every slot is busy and every customer has waited 2 minutes or more for a reply.");
  });

  it("ChatDetail.struggle is null for a queued or ended chat, and level none for a calm open chat", async () => {
    mkChat("Q-1", "cus-mei", { agentId: null, section: "warm" });
    mkChat("E-1", "cus-jason", { section: "ended" });
    mkChat("T-2", "cus-priya");
    msg("T-2", "customer", at(0));
    expect(getChatDetail(app.ctx, "Q-1", when(10))!.struggle).toBeNull();
    expect(getChatDetail(app.ctx, "E-1", when(10))!.struggle).toBeNull();
    expect(getChatDetail(app.ctx, "T-2", when(10))!.struggle).toMatchObject({ level: "none", signals: [], agentNudge: null, leadNote: null, since: null });
    expect(await assessStruggleChanges(app.ctx, when(10))).toBe(0);
  });
});

describe("Agent Monitoring", () => {
  /**
   * Chiew opens Nadia (T-1) at 100, switches to Mei Ling (T-2) at 150, replies at 200, hides the app at 210 and is back at 340.
   * Rina looks in on T-1 from Agent Monitoring from 400 to 460. T-3 (Jason) waits on another team since 40. Now is 600.
   */
  function day() {
    mkChat("T-1", "cus-nadia");
    mkChat("T-2", "cus-mei", { createdAt: at(5) });
    mkChat("T-3", "cus-jason", { state: { waitSet: { on: "internal", at: at(40), by: "chiew", note: "Billing team" } } });
    msg("T-1", "customer", at(0));
    msg("T-2", "customer", at(5));
    msg("T-2", "agent", at(200));
    msg("T-3", "customer", at(0));
    msg("T-3", "agent", at(30));
    auditRow("chiew", "chat.waiting_set", "T-3", at(40), { waitingOn: "internal", automatic: "customer", cleared: false, note: "Billing team" });
    const w = (kind: FocusSignalKind, chatId: string | null, sec: number) => signalRow("chiew", "tab-aaaaaaaa", "workbench", kind, chatId, sec);
    w("chat_selected", "T-1", 100);
    w("input", "T-1", 125);
    w("chat_selected", "T-2", 150);
    w("input", "T-2", 160);
    w("heartbeat", "T-2", 180);
    w("app_hidden", "T-2", 210);
    w("app_visible", "T-2", 340);
    for (const s of [400, 460, 520, 590]) w("heartbeat", "T-2", s);
    signalRow("rina", "tab-rrrrrrrr", "monitoring", "chat_selected", "T-1", 400);
    signalRow("rina", "tab-rrrrrrrr", "monitoring", "heartbeat", "T-1", 440);
    signalRow("rina", "tab-rrrrrrrr", "monitoring", "chat_cleared", null, 460);
  }
  const rina = () => personById(app.ctx, "rina")!;
  const chiew = () => personById(app.ctx, "chiew")!;

  it("401 without a session on every monitoring route", async () => {
    for (const url of ["/v1/monitoring/overview", "/v1/monitoring/chats/T-1", "/v1/monitoring/report.csv"]) expect((await app.inject({ url: url, headers: ANONYMOUS })).statusCode).toBe(401);
  });

  it("team scope for a Team Lead, self scope for an agent", async () => {
    day();
    mkChat("A-1", "cus-priya", { agentId: "aisyah" });
    const team = MonitoringOverview.parse((await (await signIn("rina")).get("/v1/monitoring/overview")).json());
    expect(team).toMatchObject({ scope: "team", world: "telco", trackingEnabled: true, caveat: app.ctx.scenarios.agentActivity.monitoring.caveat });
    expect(team.agents.map((a) => a.agentId)).toEqual(["chiew"]);
    expect(team.interactions.map((i) => i.chatId).sort()).toEqual(["A-1", "T-1", "T-2", "T-3"]);
    const self = MonitoringOverview.parse((await (await signIn("chiew")).get("/v1/monitoring/overview")).json());
    expect(self.scope).toBe("self");
    expect(self.agents.map((a) => a.agentId)).toEqual(["chiew"]);
    expect(self.interactions.map((i) => i.chatId).sort()).toEqual(["T-1", "T-2", "T-3"]);
  });

  it("interaction detail: 404 unknown or other world, 403 in self scope for someone else's chat", async () => {
    day();
    mkChat("A-1", "cus-priya", { agentId: "aisyah" });
    db().insert(schema.customers).values({ id: "cus-live-0001", nameMasked: "S••• K.", nameFull: "Siti Kamal", nricMasked: "900101-18-••••", nricFull: "900101-18-4321", phoneMasked: "+60 12-••• 4321", phoneFull: "+60 12-000 4321", account: "Sutera Pay" }).run();
    mkChat("L-1", "cus-live-0001", { world: "ewallet" });
    const c = await signIn("chiew");
    const r = await signIn("rina");
    expect((await c.get("/v1/monitoring/chats/NOPE")).statusCode).toBe(404);
    expect((await c.get("/v1/monitoring/chats/L-1")).statusCode).toBe(404);
    expect((await c.get("/v1/monitoring/chats/A-1")).statusCode).toBe(403);
    expect((await c.get("/v1/monitoring/chats/T-1")).statusCode).toBe(200);
    expect((await r.get("/v1/monitoring/chats/A-1")).statusCode).toBe(200);
    expect(InteractionEffortDetail.safeParse((await r.get("/v1/monitoring/chats/T-1")).json()).success).toBe(true);
  });

  it("works out the agent's day, app state and chat on screen, and the Recent Activity lines", () => {
    day();
    const o = monitoringOverview(app.ctx, rina(), "telco", when(600));
    const a = o.agents[0];
    expect(a).toMatchObject({ agentId: "chiew", appState: "focused", lastSeenAt: at(590), slots: { used: 3, max: 3 }, currentChat: { chatId: "T-2", customerName: "Mei Ling T.", channel: "whatsapp", since: at(340) } });
    expect(a.today).toEqual({ focusSec: 370, activeSec: 30, inactiveFocusSec: 340, composeSec: 0, sessions: 3, sessionsWithoutResponse: 2, switches: 1, switchesPerHour: 9.7, focusLosses: 1, responses: 2 }); // replies to Jason at 30 and Mei Ling at 200
    expect(o.totals).toMatchObject({ openInteractions: 3, openByChannel: { whatsapp: 3, live_chat: 0, email: 0 }, focusSec: 370, activeSec: 30, inactiveFocusSec: 340, sessionsWithoutResponse: 2, customersWaiting: 2, longestWaitSec: 600 });
    expect(o.recent.map((r) => r.text)).toEqual([
      "Rina K. looked in on the chat with N•••• A.",
      "Chiew came back to the chat with Mei Ling T.",
      "Chiew's app was hidden for 2:10.",
      "Chiew replied to Mei Ling T.",
      "Chiew switched from N•••• A. to Mei Ling T.",
      "Chiew opened the chat with N•••• A.",
    ]);
    expect(o.recent.map((r) => r.kind)).toEqual(["opened", "returned", "app_hidden", "replied", "switched", "opened"]);
  });

  it("escalation effort from a Team Lead looking in from Agent Monitoring; the timeline and waits of the interaction", () => {
    day();
    const d = interactionDetail(app.ctx, rina(), "telco", "T-1", when(600));
    expect(d.effort).toMatchObject({ focusSec: 110, escalationSec: 60, multiAgentSec: 0, activeSec: 15, effortSec: 15, elapsedSec: 600, customerWaitSec: 600 });
    expect(d.timeline.map((s) => [s.personName, s.surface, s.endReason, s.focusSec])).toEqual([["Chiew", "workbench", "switched", 50], ["Rina K.", "monitoring", "cleared", 60]]);
    expect(d).toMatchObject({ status: "open", pendingParty: "agent", sessions: 2, sessionsWithoutResponse: 2, focusedNow: [] });
    expect(interactionDetail(app.ctx, rina(), "telco", "T-2", when(600)).focusedNow).toEqual([{ personId: "chiew", personName: "Chiew", since: at(340) }]);
  });

  it("internal dependency from the Internal Investigation switch; Waiting for Agent set by hand stays the agent's wait", () => {
    day();
    const d = interactionDetail(app.ctx, chiew(), "telco", "T-3", when(600));
    expect(d.pendingParty).toBe("internal");
    expect(d.waits).toEqual([{ party: "agent", from: at(0), to: at(30) }, { party: "customer", from: at(30), to: at(40) }, { party: "internal", from: at(40), to: null }]);
    expect(d.effort).toMatchObject({ agentWaitSec: 30, internalWaitSec: 560, externalWaitSec: 0, customerWaitSec: 590, waitingOnCustomerSec: 10, queueSec: 0, elapsedSec: 600 });
    mkChat("T-4", "cus-priya", { state: { waitSet: { on: "agent", at: at(40), by: "chiew" } } });
    msg("T-4", "customer", at(0));
    msg("T-4", "agent", at(30));
    auditRow("chiew", "chat.waiting_set", "T-4", at(40), { waitingOn: "agent", automatic: "customer", cleared: false, note: null });
    const hand = interactionDetail(app.ctx, chiew(), "telco", "T-4", when(600));
    expect(hand.pendingParty).toBe("agent");
    expect(hand.waits.at(-1)).toEqual({ party: "agent", from: at(40), to: null });
    expect(hand.effort).toMatchObject({ agentWaitSec: 590, internalWaitSec: 0 });
  });

  it("puts open chats at help first, then watch, then the longest wait, then ended chats", () => {
    day();
    mkChat("W-1", "cus-priya", { emotion: "Angry", createdAt: at(500) });
    msg("W-1", "customer", at(500));
    auditRow("chiew", "chat.message_blocked", "W-1", at(510));
    auditRow("chiew", "chat.message_blocked", "W-1", at(520));
    mkChat("H-1", "cus-priya", { emotion: "Frustrated", createdAt: at(1) });
    msg("H-1", "customer", at(1));
    auditRow("chiew", "chat.message_blocked", "H-1", at(30));
    auditRow("chiew", "chat.message_blocked", "H-1", at(40));
    const o = monitoringOverview(app.ctx, rina(), "telco", when(600));
    expect(o.interactions.map((i) => [i.chatId, i.struggle.level])).toEqual([["H-1", "help"], ["W-1", "watch"], ["T-1", "none"], ["T-3", "none"], ["T-2", "none"]]);
    expect(o.totals.needsHelp).toBe(1);
    expect(o.agents[0]).toMatchObject({ needsHelp: 1, watch: 1 });
  });

  it("Download Report (CSV): the scope's interactions, masked names, audited monitoring.report_downloaded", async () => {
    day();
    const r = await (await signIn("rina")).get("/v1/monitoring/report.csv");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.headers["content-disposition"]).toMatch(/^attachment; filename="agent-activity-report-telco-\d{4}-\d{2}-\d{2}\.csv"$/);
    const lines = r.body.trim().split("\r\n");
    expect(lines[0].split(",").slice(0, 4)).toEqual(["Chat", "Customer", "Channel", "Agent"]);
    expect(lines).toHaveLength(4);
    expect(r.body).toContain("N•••• A.");
    expect(r.body).not.toContain("Nadia Aziz");
    expect(r.body).toContain("WhatsApp");
    const rows = audits("monitoring.report_downloaded");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: "rina" });
    expect(JSON.parse(rows[0].payload!)).toEqual({ scope: "team", world: "telco", rows: 3 });
  });
});

describe("GET and PUT /v1/settings/activity", () => {
  it("defaults to tracking and nudges on, audits each change once, and refuses a bad body", async () => {
    expect(ActivitySettings.parse((await app.inject("/v1/settings/activity")).json())).toEqual({ trackingEnabled: true, agentNudges: true });
    expect((await putSettings({ trackingEnabled: "no" })).statusCode).toBe(400);
    expect(audits("settings.updated")).toHaveLength(0);
    const r = await putSettings({ agentNudges: false });
    expect(r.json()).toEqual({ trackingEnabled: true, agentNudges: false });
    await putSettings({ agentNudges: false });
    const rows = audits("settings.updated");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: "rina", target: "activity.agentNudges" });
    expect(JSON.parse(rows[0].payload!)).toEqual({ area: "activity", before: { agentNudges: true }, after: { agentNudges: false } });
    expect(ActivitySettings.parse((await app.inject("/v1/settings/activity")).json())).toEqual({ trackingEnabled: true, agentNudges: false });
  });

  it("refuses a change without settings.manage (403 for Chiew, 401 signed out)", async () => {
    expect((await putSettings({ agentNudges: false }, "chiew")).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: "/v1/settings/activity", payload: { agentNudges: false }, headers: ANONYMOUS })).statusCode).toBe(401);
    expect(ActivitySettings.parse((await app.inject("/v1/settings/activity")).json())).toEqual({ trackingEnabled: true, agentNudges: true });
  });
});
