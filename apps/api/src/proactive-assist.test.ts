import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { AssistFeedbackResponse, ChatAuditTrail, ChatDetail, MonitoringOverview, type FocusSignalKind } from "@dairis/contracts";
import { bearerFor, makeTestApp } from "./testing.js";
import { PHONES } from "./workbench.helpers.js";
import { useGoldApp } from "./gold.helpers.js";
import { getChatDetail } from "./chats/views.js";
import { MOOD_HISTORY, patchState, recordMood, stateOf } from "./airis/state.js";
import { personById } from "./gold/people.js";
import { assessStruggleChanges, monitoringOverview } from "./activity/service.js";
import type { App } from "./app.js";

/**
 * docs/behavioral-intelligence.md: rule version 2 struggle signals from stored data (5.8), proactive assistance (5.8) and cooldown
 * effectiveness in Agent Monitoring (5.3).
 */

describe("rule version 2 signals from the stored conversation (fixed clock)", () => {
  let app: App;
  beforeEach(async () => {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
  });
  afterEach(async () => {
    await app.close();
  });
  const T0 = Date.parse("2026-12-07T10:00:00.000Z");
  const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
  const when = (sec: number) => new Date(T0 + sec * 1000);
  let n = 0;
  const mkChat = (id: string, o: { section?: "active" | "ended"; emotion?: string | null; state?: Record<string, unknown> } = {}) =>
    app.ctx.db.insert(schema.chats).values({ id, customerId: "cus-nadia", agentId: "chiew", scenarioId: "adhoc", world: "telco", section: o.section ?? "active", step: 0, verified: false, emotion: o.emotion ?? null, closeReason: null, caseAction: null, state: JSON.stringify(o.state ?? {}), createdAt: at(0) }).run();
  const msg = (chatId: string, sender: "customer" | "agent", sec: number, text = "…") => app.ctx.db.insert(schema.messages).values({ id: `m-${++n}`, chatId, sender, text, tag: null, checkResult: null, sentAt: at(sec) }).run();
  const auditRow = (actor: string, action: string, target: string, sec: number, payload: Record<string, unknown> = {}) => app.ctx.db.insert(schema.auditEvents).values({ id: `a-${++n}`, actor, action, target, payload: JSON.stringify(payload), at: at(sec) }).run();
  const signal = (kind: FocusSignalKind, chatId: string | null, sec: number) => app.ctx.db.insert(schema.focusSignals).values({ id: `s-${++n}`, personId: "chiew", tabId: "tab-aaaaaaaa", surface: "workbench", world: "telco", kind, chatId, at: at(sec), receivedAt: at(sec) }).run();
  const signalsAt = (id: string, sec: number) => getChatDetail(app.ctx, id, when(sec))!.struggle!.signals;
  const validated = (sec: number, criteria: Array<[string, "pass" | "flag" | "not_assessed"]>) =>
    auditRow("chiew", "chat.response_validated", "T-1", sec, { criteria: criteria.map(([criterion, outcome]) => ({ criterion, outcome, action: "guide", source: "rule" })), ruleVersion: 1, provider: "mock", model: null });

  it("unresolved customer questions: questions since the agent's last reply, never a verification answer", () => {
    mkChat("T-1");
    msg("T-1", "customer", 0, "How much is roaming in Japan?");
    msg("T-1", "agent", 30, "Asia Roam is RM 38 for 7 days.");
    msg("T-1", "customer", 40, "Does it include calls? And when does it start?");
    msg("T-1", "customer", 50, "[Answer: postcode]");
    const s = signalsAt("T-1", 100).find((x) => x.code === "unresolved_questions");
    expect(s).toEqual({ code: "unresolved_questions", kind: "conversation", label: "Unresolved Customer Questions", evidence: "Customer questions without a reply: 2. The oldest was asked 1:00 ago." });
    msg("T-1", "agent", 110, "Calls are not included.");
    expect(signalsAt("T-1", 120).map((x) => x.code)).not.toContain("unresolved_questions");
  });

  it("possible knowledge gap: accuracy and completeness flags from Response Validation, or Articulate rewrites", () => {
    mkChat("T-1");
    msg("T-1", "customer", 0, "Hello");
    validated(10, [["accuracy", "flag"], ["professionalism", "flag"], ["completeness", "pass"]]);
    validated(20, [["accuracy", "not_assessed"], ["relevance", "flag"]]);
    expect(signalsAt("T-1", 30).map((x) => x.code)).not.toContain("knowledge_gap");
    validated(25, [["completeness", "flag"]]);
    expect(signalsAt("T-1", 30).find((x) => x.code === "knowledge_gap")!.evidence).toBe("2 accuracy or completeness flags from Response Validation in this chat.");
    mkChat("T-2");
    msg("T-2", "customer", 0, "Hello");
    auditRow("chiew", "articulator.articulated", "T-2", 10, { language: "English" });
    auditRow("chiew", "articulator.articulated", "T-2", 20, { language: "English" });
    expect(signalsAt("T-2", 30).find((x) => x.code === "knowledge_gap")!.evidence).toBe("Replies rewritten with Articulate 2 times in this chat.");
  });

  it("rising frustration from the mood history the engine keeps; recordMood keeps the last changes only", () => {
    mkChat("T-1", { emotion: "Angry", state: { moods: [{ mood: "Pleased", at: at(0) }, { mood: "Concerned", at: at(20) }, { mood: "Angry", at: at(40) }] } });
    msg("T-1", "customer", 0, "Hello");
    expect(signalsAt("T-1", 60).find((x) => x.code === "rising_frustration")!.evidence).toBe("The customer's mood went from pleased to angry.");
    mkChat("T-2");
    for (const mood of ["Neutral", "Neutral", "Concerned", "Frustrated", "Angry", "Concerned", "Neutral"]) recordMood(app.ctx.db, "T-2", mood, at(1));
    const moods = stateOf(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, "T-2")).get()!).moods!.map((m) => m.mood);
    // The repeated Neutral is one reading; only the last MOOD_HISTORY are kept.
    expect(moods).toEqual(["Concerned", "Frustrated", "Angry", "Concerned", "Neutral"]);
    expect(moods).toHaveLength(MOOD_HISTORY);
  });

  describe("excessive focus for the case type", () => {
    /** Three ended Broadband chats with 100, 200 and 300 s of Chiew's focus, closed at 900. */
    function ended(count: number) {
      [100, 200, 300].slice(0, count).forEach((focus, k) => {
        const id = `E-${k + 1}`;
        mkChat(id, { section: "ended" });
        msg(id, "customer", 0, "My wifi keeps dropping");
        auditRow("chiew", "chat.closed", id, 900, {});
        const from = 10 + k * 300;
        signal("chat_selected", id, from);
        // A heartbeat every 50 s keeps the tab from going stale (75 s).
        for (let s = from + 50; s < from + focus; s += 50) signal("heartbeat", id, s);
        signal("chat_cleared", null, from + focus);
      });
    }
    /** The open Broadband chat, on screen from 1000 to `until` with a heartbeat every minute. */
    function open(until: number) {
      mkChat("O-1");
      msg("O-1", "customer", 1000, "Hi, my wifi keeps dropping since this morning");
      signal("chat_selected", "O-1", 1000);
      for (let s = 1060; s <= until; s += 60) signal("heartbeat", "O-1", s);
    }

    it("against the median of three or more ended chats of the same category, over 1.5 times it", () => {
      ended(3);
      open(1300);
      expect(signalsAt("O-1", 1300).map((x) => x.code)).not.toContain("excessive_focus");
      expect(signalsAt("O-1", 1301).find((x) => x.code === "excessive_focus")).toEqual({
        code: "excessive_focus",
        kind: "time",
        label: "Excessive Focus for This Case Type",
        evidence: "On screen for 5:01, over 1.5 times the usual 3:20 for Broadband chats (median of 3 ended chats).",
      });
    });

    it("against the category baseline from agent-activity.yaml with fewer ended chats, and the evidence says so", () => {
      ended(2);
      open(1720);
      expect(signalsAt("O-1", 1720).map((x) => x.code)).not.toContain("excessive_focus");
      expect(signalsAt("O-1", 1721).find((x) => x.code === "excessive_focus")!.evidence).toBe("On screen for 12:01, over the Broadband baseline of 12:00 (fewer than 3 ended chats to compare).");
    });
  });
});

describe("proactive assistance (docs/behavioral-intelligence.md 5.8)", () => {
  const g = useGoldApp();
  const ID = "C-1001";
  const chatRow = () => g.chatRow(ID);
  const flags = (count: number) => {
    for (let k = 0; k < count; k++)
      g.app.ctx.db.insert(schema.auditEvents).values({ id: `rv-${Math.random()}`, actor: "chiew", action: "chat.response_validated", target: ID, payload: JSON.stringify({ criteria: [{ criterion: "accuracy", outcome: "flag", action: "guide", source: "rule" }] }), at: new Date().toISOString() }).run();
  };
  const blocked = (count: number) => {
    for (let k = 0; k < count; k++) g.app.ctx.db.insert(schema.auditEvents).values({ id: `bd-${Math.random()}`, actor: "chiew", action: "chat.message_blocked", target: ID, payload: "{}", at: new Date().toISOString() }).run();
  };
  const mood = (emotion: string) => g.app.ctx.db.update(schema.chats).set({ emotion }).where(eq(schema.chats.id, ID)).run();
  const feedback = (body: unknown, id = ID) => g.post(`/v1/chats/${id}/assist/feedback`, body);
  const offered = () => g.audits("airis.assist_offered");
  const detail = async () => ChatDetail.parse((await g.app.inject(`/v1/chats/${ID}`)).json());
  async function nadia() {
    await g.online();
    await g.say(PHONES.nadia, "I’m going to Tokyo next week, will my data work?");
  }

  it("offers the closest current Gold Case, the approved playbook, its steps and the article once when the level rises to watch with a knowledge gap", async () => {
    await nadia();
    flags(2);
    mood("Angry");
    expect(await assessStruggleChanges(g.app.ctx)).toBe(1);
    expect(offered()).toHaveLength(1);
    const row = offered()[0];
    expect(row).toMatchObject({ actor: "airis", target: ID });
    expect(JSON.parse(row.payload!)).toEqual({ agentId: "chiew", level: "watch", trigger: "knowledge_gap", goldCaseId: "GC-012", goldCaseVersion: 1, relevance: 0.75, playbookId: "PB-021", playbookVersion: 1, articleId: "KB-3102", steps: expect.any(Number), ruleVersion: 2 });
    const d = await detail();
    expect(d.struggle).toMatchObject({ level: "watch", likelyCause: "competency_gap" });
    expect(d.assist).toMatchObject({
      offerId: row.id,
      goldCase: { id: "GC-012", relevance: { score: 0.75, current: true } },
      playbook: { id: "PB-021", version: 1 },
      article: { id: "KB-3102" },
      why: g.app.ctx.scenarios.agentActivity.struggle.assist.why.knowledge_gap,
    });
    expect(d.assist!.steps[0]).toBe("Verify identity");
    expect(d.assist!.steps.length).toBe(JSON.parse(row.payload!).steps);
    // Assessed again at the same level: no second offer. A rise from watch to help keeps the standing offer.
    expect(await assessStruggleChanges(g.app.ctx)).toBe(0);
    blocked(2);
    expect(await assessStruggleChanges(g.app.ctx)).toBe(1);
    expect(stateOf(chatRow()).struggle?.level).toBe("help");
    expect(offered()).toHaveLength(1);
    expect((await detail()).assist?.offerId).toBe(row.id);
    // The chat Audit Trail names it.
    const trail = ChatAuditTrail.parse((await g.app.inject(`/v1/chats/${ID}/audit`)).json());
    expect(trail.rows.find((r) => r.decision === "Help Offered")).toMatchObject({ actor: "Airis", tone: "info" });
  });

  it("feedback: opened, used and dismissed are audited; 409 for an offer that is not current, 404 for an unknown chat, 400 for a bad body", async () => {
    await nadia();
    flags(2);
    mood("Angry");
    await assessStruggleChanges(g.app.ctx);
    const offerId = (await detail()).assist!.offerId;
    for (const action of ["opened", "used"]) {
      const r = await feedback({ offerId, action });
      expect(r.statusCode).toBe(200);
      expect(AssistFeedbackResponse.parse(r.json())).toEqual({ ok: true });
    }
    expect(g.audits("airis.assist_feedback").map((a) => [a.actor, a.target, JSON.parse(a.payload!)])).toEqual([
      ["chiew", ID, { offerId, action: "opened", goldCaseId: "GC-012", playbookId: "PB-021" }],
      ["chiew", ID, { offerId, action: "used", goldCaseId: "GC-012", playbookId: "PB-021" }],
    ]);
    const stale = await feedback({ offerId: "a-not-this-one", action: "dismissed" });
    expect([stale.statusCode, stale.json().message ?? stale.json().error]).toEqual([409, "This offer is no longer current"]);
    expect((await feedback({ offerId, action: "liked" })).statusCode).toBe(400);
    expect((await feedback({ action: "opened" })).statusCode).toBe(400);
    expect((await feedback({ offerId, action: "opened" }, "C-9999")).statusCode).toBe(404);
    expect(g.audits("airis.assist_feedback")).toHaveLength(2);
    const trail = ChatAuditTrail.parse((await g.app.inject(`/v1/chats/${ID}/audit`)).json());
    expect(trail.rows.find((r) => r.decision === "Help Used")).toMatchObject({ tone: "ok" });
  });

  it("watch with unresolved questions offers too; back to none clears the offer (its feedback is then 409); the next rise makes a new offer", async () => {
    await nadia();
    // A second question, and every one of Chiew's slots busy with a customer waiting on her for over 2 minutes (juggling): watch.
    const later = new Date(Date.now() + 130_000);
    g.app.ctx.db.insert(schema.messages).values({ id: "pa-q2", chatId: ID, sender: "customer", text: "Can you add it for me?", tag: null, checkResult: null, sentAt: new Date().toISOString() }).run();
    const slots = (max: number) => g.app.ctx.db.update(schema.agents).set({ maxSlots: max }).where(eq(schema.agents.id, "chiew")).run();
    slots(1);
    expect(await assessStruggleChanges(g.app.ctx, later)).toBe(1);
    expect(stateOf(chatRow()).struggle?.level).toBe("watch");
    const first = (await detail()).assist!;
    expect(first.why).toBe(g.app.ctx.scenarios.agentActivity.struggle.assist.why.unresolved_questions);
    expect(JSON.parse(offered()[0].payload!)).toMatchObject({ level: "watch", trigger: "unresolved_questions" });
    slots(3);
    expect(await assessStruggleChanges(g.app.ctx, later)).toBe(1);
    expect(stateOf(chatRow()).struggle?.level ?? "none").toBe("none");
    expect((await detail()).assist).toBeNull();
    expect(stateOf(chatRow()).assist).toBeNull();
    expect((await feedback({ offerId: first.offerId, action: "dismissed" })).statusCode).toBe(409);
    slots(1);
    await assessStruggleChanges(g.app.ctx, later);
    const second = (await detail()).assist!.offerId;
    expect(second).not.toBe(first.offerId);
    expect(offered().map((a) => a.id)).toEqual([first.offerId, second]);
  });

  it("no offer at watch without a knowledge gap or unresolved questions; at help the why says so", async () => {
    await nadia();
    blocked(2);
    mood("Angry");
    await assessStruggleChanges(g.app.ctx);
    expect(stateOf(chatRow()).struggle?.level).toBe("watch");
    expect(offered()).toHaveLength(0);
    expect((await detail()).assist).toBeNull();
    // Rising frustration as well: three signals, help.
    patchState(g.app.ctx.db, ID, { moods: [{ mood: "Happy", at: new Date().toISOString() }, { mood: "Angry", at: new Date().toISOString() }] });
    await assessStruggleChanges(g.app.ctx);
    expect(stateOf(chatRow()).struggle?.level).toBe("help");
    expect(offered()).toHaveLength(1);
    expect(JSON.parse(offered()[0].payload!)).toMatchObject({ level: "help", trigger: "help" });
    expect((await detail()).assist?.why).toBe(g.app.ctx.scenarios.agentActivity.struggle.assist.why.help);
  });

  it("Agent Monitoring counts today's offers and the feedback per agent and in total", async () => {
    await nadia();
    flags(2);
    mood("Angry");
    await assessStruggleChanges(g.app.ctx);
    const offerId = (await detail()).assist!.offerId;
    await feedback({ offerId, action: "opened" });
    await feedback({ offerId, action: "dismissed" });
    const o = MonitoringOverview.parse(monitoringOverview(g.app.ctx, personById(g.app.ctx, "rina")!, "telco"));
    expect(o.agents.find((a) => a.agentId === "chiew")!.assist).toEqual({ offered: 1, opened: 1, used: 0, dismissed: 1 });
    expect(o.assist).toEqual({ offered: 1, opened: 1, used: 0, dismissed: 1 });
  });

  it("the engine keeps the mood history as it changes the emotion", async () => {
    await nadia();
    const row = chatRow();
    expect(row.emotion).not.toBeNull();
    expect(stateOf(row).moods?.at(-1)?.mood).toBe(row.emotion);
  });
});

describe("cooldown effectiveness in Agent Monitoring (docs/behavioral-intelligence.md 5.3)", () => {
  let app: App;
  beforeEach(async () => {
    app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0 });
    // Settings changes need settings.manage: Rina (Team Lead) makes them.
    expect((await app.inject({ method: "PUT", url: "/v1/settings/chat-timing", headers: await bearerFor(app, "rina"), payload: { sendPauseSec: 30 } })).statusCode).toBe(200);
  });
  afterEach(async () => {
    await app.close();
  });
  const T0 = Date.parse("2026-12-07T10:00:00.000Z");
  const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
  let n = 0;
  const mkChat = (id: string, channel: "whatsapp" | "live_chat" | "email" = "whatsapp") =>
    app.ctx.db.insert(schema.chats).values({ id, customerId: "cus-nadia", agentId: "chiew", scenarioId: "adhoc", world: "telco", channel, section: "active", step: 0, verified: false, emotion: null, closeReason: null, caseAction: null, state: "{}", createdAt: at(0) }).run();
  const msg = (chatId: string, sender: "customer" | "agent", sec: number) => app.ctx.db.insert(schema.messages).values({ id: `cm-${++n}`, chatId, sender, text: "…", tag: null, checkResult: null, sentAt: at(sec) }).run();
  const auditRow = (actor: string, action: string, target: string, sec: number, payload: Record<string, unknown>) => app.ctx.db.insert(schema.auditEvents).values({ id: `ca-${++n}`, actor, action, target, payload: JSON.stringify(payload), at: at(sec) }).run();

  it("per agent and overall: pauses, redirected, customers served, overrides, essential bypasses and the other customers' longest wait", async () => {
    // T-1: customer 0, Chiew 100 (pause 100 to 130). T-2: customer 50, Chiew 110 (pause 110 to 140). E-1 on Email, answered at 20: no pause.
    mkChat("T-1");
    mkChat("T-2");
    mkChat("E-1", "email");
    msg("T-1", "customer", 0);
    msg("T-1", "agent", 100);
    msg("T-2", "customer", 50);
    msg("T-2", "agent", 110);
    msg("E-1", "customer", 0);
    msg("E-1", "agent", 20);
    // Chiew opens T-2 during the first pause and answers it there; she overrode one pause, and one send went out as an essential exception.
    app.ctx.db.insert(schema.focusSignals).values({ id: "cs-1", personId: "chiew", tabId: "tab-aaaaaaaa", surface: "workbench", world: "telco", kind: "chat_selected", chatId: "T-2", at: at(105), receivedAt: at(105) }).run();
    app.ctx.db.insert(schema.focusSignals).values({ id: "cs-2", personId: "chiew", tabId: "tab-aaaaaaaa", surface: "workbench", world: "telco", kind: "heartbeat", chatId: "T-2", at: at(125), receivedAt: at(125) }).run();
    auditRow("chiew", "chat.send_pause_override", "T-1", 105, { reason: "customer_waiting", note: null, pausedUntil: at(130) });
    auditRow("chiew", "chat.send_pause_exception", "T-2", 120, { kind: "essential" });
    const o = MonitoringOverview.parse(monitoringOverview(app.ctx, personById(app.ctx, "rina")!, "telco", new Date(T0 + 600_000)));
    // T-2 had waited 50 s when the first pause began and was answered in it; nobody else waited when the second began.
    const expected = { pauses: 2, redirected: 1, servedOther: 1, overrides: 1, essentialBypasses: 1, redirectRate: 0.5, avgOtherWaitAtStartSec: 50, avgOtherWaitAtEndSec: 0 };
    expect(o.agents.find((a) => a.agentId === "chiew")!.pacing).toEqual(expected);
    expect(o.pacing).toEqual(expected);
  });

  it("is all zeros while the send pause is off", async () => {
    expect((await app.inject({ method: "PUT", url: "/v1/settings/chat-timing", headers: await bearerFor(app, "rina"), payload: { sendPauseSec: 0 } })).statusCode).toBe(200);
    mkChat("T-1");
    msg("T-1", "customer", 0);
    msg("T-1", "agent", 100);
    const o = monitoringOverview(app.ctx, personById(app.ctx, "rina")!, "telco", new Date(T0 + 600_000));
    expect(o.pacing).toMatchObject({ pauses: 0, redirectRate: 0 });
  });
});
