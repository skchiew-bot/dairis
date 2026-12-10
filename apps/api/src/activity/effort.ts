import type { EffortBreakdown, PendingParty, WaitSpan } from "@dairis/contracts";
import { computeWait, isCustomerFacing, type WaitMessage } from "../chats/waiting.js";
import { personTotals, secOf, type DerivedSession } from "./derive.js";

/** Effort to Resolution (docs/agent-activity.md section 4). Pure: messages, waiting switches and focus sessions in, figures out. */

/** Roles whose focus on a chat is escalation effort (a Team Lead or QA Reviewer looking in). */
export const ESCALATION_ROLES = new Set(["Team Lead", "QA Reviewer"]);

/**
 * One switch change: a chat.waiting_set audit row (set by hand) or a chat.pending_party_detected row (read by Airis from the agent's
 * reply, at that reply's time). The switch as it stood from `at`. cleared: back to the last-message rule.
 */
export interface WaitingSetRow {
  at: string;
  on: PendingParty;
  cleared: boolean;
}

export interface WaitInput {
  /** The first customer message (the start of the interaction). Null: the chat's creation time is used. */
  firstCustomerAt: string | null;
  createdAt: string;
  /** When an agent took the chat. Null while it has never been assigned. */
  assignedAt: string | null;
  /** When it closed. Null while it is open. */
  endedAt: string | null;
  /** Oldest first. */
  messages: WaitMessage[];
  waitingSets: WaitingSetRow[];
  reminderTag: RegExp;
  now: Date;
}

/**
 * The chat's wait timeline. From the first customer message to assignment it is queued; after that, at every moment, it waits on the
 * agent, an internal team, an external party or the customer, exactly as computeWait says with the messages and the switch as they
 * stood then (docs/behavioral-intelligence.md 5.4). Waiting for Agent set by hand is still the agent. Nothing after the close. Spans
 * never overlap; the last one runs (to: null) while the chat is open.
 */
export function waitSpans(i: WaitInput): WaitSpan[] {
  const startMs = Date.parse(i.firstCustomerAt ?? i.createdAt);
  const endMs = i.endedAt ? Date.parse(i.endedAt) : i.now.getTime();
  if (!(endMs > startMs)) return [];
  const spans: Array<{ party: WaitSpan["party"]; from: number; to: number }> = [];
  const push = (party: WaitSpan["party"], from: number, to: number) => {
    if (to <= from) return;
    const last = spans.at(-1);
    if (last && last.party === party && last.to === from) last.to = to;
    else spans.push({ party, from, to });
  };
  const assignedMs = i.assignedAt === null ? null : Math.min(endMs, Math.max(startMs, Date.parse(i.assignedAt)));
  if (assignedMs === null) push("queue", startMs, endMs);
  else {
    push("queue", startMs, assignedMs);
    const facing = i.messages.filter(isCustomerFacing);
    const sets = [...i.waitingSets].sort((a, b) => a.at.localeCompare(b.at));
    const points = [...new Set([assignedMs, ...facing.map((m) => Date.parse(m.sentAt)), ...sets.map((s) => Date.parse(s.at))].filter((t) => t >= assignedMs && t < endMs))].sort((a, b) => a - b);
    points.forEach((p, k) => {
      const to = points[k + 1] ?? endMs;
      const upTo = i.messages.filter((m) => Date.parse(m.sentAt) <= p);
      const set = [...sets].reverse().find((s) => Date.parse(s.at) <= p);
      const waitSet = set && !set.cleared ? { on: set.on, at: set.at, by: "" } : null;
      const w = computeWait({ agentId: "assigned", section: "active" }, upTo, i.reminderTag, waitSet);
      // With no customer-facing message yet, the turn is the agent's (an assigned chat always starts with the customer writing).
      const party: WaitSpan["party"] = w.waitingOn ?? "agent";
      push(party, p, to);
    });
  }
  return spans.map((s, k) => ({ party: s.party, from: new Date(s.from).toISOString(), to: k === spans.length - 1 && !i.endedAt ? null : new Date(s.to).toISOString() }));
}

export interface EffortInput {
  /** Every person's focus sessions on this chat. */
  sessions: DerivedSession[];
  waits: WaitSpan[];
  assignedAgentId: string | null;
  roleOf: (personId: string) => string;
  /** The first customer message (or the chat's creation). */
  startAt: string;
  endedAt: string | null;
  now: Date;
}

/**
 * The Effort to Resolution breakdown. Per person, focus, active and compose are unions (two tabs of one person count once); then
 * they are added across people (two people at once is two people's effort). Escalation is focus by a Team Lead or QA Reviewer;
 * multi-agent is focus by anyone else who is not the assigned agent. Waits are the sum of the spans of each party.
 */
export function effortBreakdown(i: EffortInput): EffortBreakdown {
  const nowMs = i.now.getTime();
  const byPerson = new Map<string, DerivedSession[]>();
  for (const s of i.sessions) byPerson.set(s.personId, [...(byPerson.get(s.personId) ?? []), s]);
  let focusMs = 0;
  let activeMs = 0;
  let composeMs = 0;
  let escalationMs = 0;
  let multiMs = 0;
  for (const [personId, sessions] of byPerson) {
    const t = personTotals(sessions);
    focusMs += t.focusMs;
    activeMs += t.activeMs;
    composeMs += t.composeMs;
    if (ESCALATION_ROLES.has(i.roleOf(personId))) escalationMs += t.focusMs;
    else if (personId !== i.assignedAgentId) multiMs += t.focusMs;
  }
  const waitMs = (party: WaitSpan["party"]) => i.waits.filter((w) => w.party === party).reduce((n, w) => n + Math.max(0, (w.to ? Date.parse(w.to) : nowMs) - Date.parse(w.from)), 0);
  const focusSec = secOf(focusMs);
  const activeSec = Math.min(focusSec, secOf(activeMs));
  const internalWaitSec = secOf(waitMs("internal"));
  return {
    effortSec: activeSec,
    focusSec,
    activeSec,
    inactiveFocusSec: focusSec - activeSec,
    composeSec: Math.min(activeSec, secOf(composeMs)),
    customerWaitSec: secOf(waitMs("agent")) + internalWaitSec + secOf(waitMs("external")),
    agentWaitSec: secOf(waitMs("agent")),
    internalWaitSec,
    externalWaitSec: secOf(waitMs("external")),
    waitingOnCustomerSec: secOf(waitMs("customer")),
    queueSec: secOf(waitMs("queue")),
    escalationSec: Math.min(focusSec, secOf(escalationMs)),
    multiAgentSec: Math.min(focusSec, secOf(multiMs)),
    elapsedSec: secOf((i.endedAt ? Date.parse(i.endedAt) : nowMs) - Date.parse(i.startAt)),
  };
}
