import { describe, expect, it } from "vitest";
import { EffortBreakdown } from "@dairis/contracts";
import { reminderTagPattern, type WaitMessage } from "../chats/waiting.js";
import { deriveFocusSessions, type RawSignal } from "./derive.js";
import { effortBreakdown, waitSpans, type WaitInput } from "./effort.js";

/** Effort to Resolution (docs/agent-activity.md section 4). Pure: no app, no database. */
const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const TAG = reminderTagPattern("Airis to Customer · Reminder {number} of {of}, Sent for {agent}");
const m = (sender: WaitMessage["sender"], sec: number, tag: string | null = null): WaitMessage => ({ sender, tag, sentAt: at(sec) });
const spans = (i: Partial<WaitInput>) => waitSpans({ firstCustomerAt: at(0), createdAt: at(0), assignedAt: at(30), endedAt: null, messages: [], waitingSets: [], reminderTag: TAG, now: new Date(T0 + 1000_000), ...i });
const brief = (w: ReturnType<typeof spans>) => w.map((s) => [s.party, (Date.parse(s.from) - T0) / 1000, s.to === null ? null : (Date.parse(s.to) - T0) / 1000]);

/** Customer at 0, assigned at 30, reply at 60, customer at 100, "let me check with billing" at 120, Internal Investigation at 130, the answer at 400, closed at 500. */
const story: Partial<WaitInput> = {
  messages: [m("customer", 0), m("agent", 60), m("customer", 100), m("agent", 120), m("agent", 400)],
  waitingSets: [{ at: at(130), on: "internal", cleared: false }],
  endedAt: at(500),
};

describe("waitSpans", () => {
  it("is queue to assignment, then agent, customer and internal by the messages and the switch, and nothing after the close", () => {
    expect(brief(spans(story))).toEqual([
      ["queue", 0, 30],
      ["agent", 30, 60],
      ["customer", 60, 100],
      ["agent", 100, 120],
      ["customer", 120, 130],
      ["internal", 130, 400],
      ["customer", 400, 500],
    ]);
  });

  it("runs the last span (to null) while the chat is open, and queues the whole time while never assigned", () => {
    expect(brief(spans({ messages: [m("customer", 0)], now: new Date(T0 + 90_000) }))).toEqual([["queue", 0, 30], ["agent", 30, null]]);
    expect(brief(spans({ assignedAt: null, messages: [m("customer", 0)], now: new Date(T0 + 90_000) }))).toEqual([["queue", 0, null]]);
  });

  it("Waiting for Customer moves the wait to the customer from the switch; a cleared switch goes back to the last-message rule", () => {
    const w = spans({ messages: [m("customer", 0), m("customer", 100)], waitingSets: [{ at: at(110), on: "customer", cleared: false }, { at: at(150), on: "agent", cleared: true }], endedAt: at(200) });
    expect(brief(w)).toEqual([["queue", 0, 30], ["agent", 30, 110], ["customer", 110, 150], ["agent", 150, 200]]);
  });

  it("Waiting for Agent set by hand stays the agent's wait; an Airis reminder does not end it, a Kept Warm message does not change the wait", () => {
    const w = spans({
      messages: [m("customer", 0), m("agent", 50), m("airis", 200, "Airis to Customer · Reminder 1 of 2, Sent for Chiew"), m("airis", 20, "Airis to Customer · Kept Warm, Sent for Chiew")].sort((a, b) => a.sentAt.localeCompare(b.sentAt)),
      waitingSets: [{ at: at(100), on: "agent", cleared: false }],
      endedAt: at(300),
    });
    expect(brief(w)).toEqual([["queue", 0, 30], ["agent", 30, 50], ["customer", 50, 100], ["agent", 100, 300]]);
  });

  it("all five parties (docs/behavioral-intelligence.md 5.4): an internal then an external dependency read from the agent's replies, ended by the next agent or customer message", () => {
    const w = spans({
      messages: [m("customer", 0), m("agent", 60), m("airis", 150, "Airis to Customer · Reminder 1 of 2, Sent for Chiew"), m("agent", 200), m("customer", 400), m("agent", 450)],
      // Airis read "let me check with our billing team" at 60 and "the courier will call you" at 200: each switch starts at its reply.
      waitingSets: [{ at: at(60), on: "internal", cleared: false }, { at: at(200), on: "external", cleared: false }],
      endedAt: at(600),
    });
    expect(brief(w)).toEqual([["queue", 0, 30], ["agent", 30, 60], ["internal", 60, 200], ["external", 200, 400], ["agent", 400, 450], ["customer", 450, 600]]);
    // No overlap, no gap: each span starts where the one before ended.
    for (let k = 1; k < w.length; k++) expect(w[k].from).toBe(w[k - 1].to);
    const e = effortBreakdown({ sessions: [], waits: w, assignedAgentId: "chiew", roleOf: () => "Agent", startAt: at(0), endedAt: at(600), now: new Date(T0 + 1000_000) });
    expect(e).toMatchObject({ queueSec: 30, agentWaitSec: 80, internalWaitSec: 140, externalWaitSec: 200, customerWaitSec: 420, waitingOnCustomerSec: 150, elapsedSec: 600 });
    expect(e.agentWaitSec + e.internalWaitSec + e.externalWaitSec).toBe(e.customerWaitSec);
    expect(e.queueSec + e.customerWaitSec + e.waitingOnCustomerSec).toBe(e.elapsedSec);
  });
});

describe("effortBreakdown", () => {
  const sig = (personId: string, tabId: string, surface: RawSignal["surface"], kind: string, chatId: string | null, sec: number): RawSignal => ({ personId, tabId, surface, kind, chatId, at: at(sec) });
  const roles: Record<string, string> = { chiew: "Agent", farah: "Agent", rina: "Team Lead", aisyah: "QA Reviewer" };
  const sessions = deriveFocusSessions({
    signals: [
      // Chiew, the assigned agent, in two tabs that overlap for 40 s: [40, 140] and [100, 200], with input in both.
      sig("chiew", "t1", "workbench", "chat_selected", "A", 40),
      sig("chiew", "t1", "workbench", "input", "A", 50),
      sig("chiew", "t1", "workbench", "chat_cleared", null, 140),
      sig("chiew", "t2", "workbench", "chat_selected", "A", 100),
      sig("chiew", "t2", "workbench", "input", "A", 105),
      sig("chiew", "t2", "workbench", "compose_start", "A", 150),
      sig("chiew", "t2", "workbench", "compose_end", "A", 170),
      sig("chiew", "t2", "workbench", "chat_cleared", null, 200),
      // Rina (Team Lead) looks in from Agent Monitoring for 60 s; Farah, another agent, has the chat open for 30 s.
      sig("rina", "t3", "monitoring", "chat_selected", "A", 210),
      sig("rina", "t3", "monitoring", "chat_cleared", null, 270),
      sig("farah", "t4", "workbench", "chat_selected", "A", 300),
      sig("farah", "t4", "workbench", "input", "A", 305),
      sig("farah", "t4", "workbench", "chat_cleared", null, 330),
    ],
    actions: [{ personId: "chiew", chatId: "A", at: at(120) }],
    now: new Date(T0 + 600_000),
    activeWindowSec: 15,
    // The list leaves out the 20 s heartbeats, so a long stale window keeps each tab alive between its signals.
    staleAfterSec: 10_000,
  });
  const waits = spans(story);
  const e = effortBreakdown({ sessions, waits, assignedAgentId: "chiew", roleOf: (id) => roles[id] ?? "", startAt: at(0), endedAt: at(500), now: new Date(T0 + 600_000) });

  it("matches the contract", () => {
    expect(EffortBreakdown.safeParse(e).success).toBe(true);
  });

  it("adds each person's focus, active and compose, counting one person's two tabs once", () => {
    // Chiew [40, 200] = 160 s, Rina 60 s, Farah 30 s.
    expect(e.focusSec).toBe(250);
    // Chiew: input [50,65], [105,120], action [120,135], compose [150,170] = 15 + 30 + 20 = 65. Farah: [305,320] = 15. Rina: none.
    expect(e.activeSec).toBe(80);
    expect(e.effortSec).toBe(e.activeSec);
    expect(e.inactiveFocusSec).toBe(170);
    expect(e.composeSec).toBe(20);
  });

  it("escalation is a Team Lead's or QA Reviewer's focus, multi-agent is other agents' focus", () => {
    expect(e.escalationSec).toBe(60);
    expect(e.multiAgentSec).toBe(30);
  });

  it("splits the elapsed time into queue, customer waiting (with internal dependency) and waiting on customer, with no double counting", () => {
    expect(e).toMatchObject({ queueSec: 30, customerWaitSec: 320, agentWaitSec: 50, internalWaitSec: 270, externalWaitSec: 0, waitingOnCustomerSec: 150, elapsedSec: 500 });
    expect(e.agentWaitSec + e.internalWaitSec + e.externalWaitSec).toBe(e.customerWaitSec);
    expect(e.queueSec + e.customerWaitSec + e.waitingOnCustomerSec).toBe(e.elapsedSec);
  });
});
