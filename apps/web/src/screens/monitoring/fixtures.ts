/** Contract-checked sample data for the Agent Monitoring unit tests. Fictional people and chats only. */
import { InteractionEffort, InteractionEffortDetail, MonitoringOverview, type EffortBreakdown } from "@dairis/contracts";

export const T0 = "2026-12-10T02:00:00.000Z";
export const at = (sec: number) => new Date(Date.parse(T0) + sec * 1000).toISOString();

export const effort = (over: Partial<EffortBreakdown> = {}): EffortBreakdown => ({
  effortSec: 180, focusSec: 300, activeSec: 180, inactiveFocusSec: 120, composeSec: 60,
  customerWaitSec: 240, agentWaitSec: 180, internalWaitSec: 60, externalWaitSec: 0, waitingOnCustomerSec: 90, queueSec: 30,
  escalationSec: 0, multiAgentSec: 0, elapsedSec: 360, ...over,
});

export const interaction = (over: Partial<InteractionEffort> = {}): InteractionEffort => InteractionEffort.parse({
  chatId: "C-1001", customerName: "Mei L***", channel: "whatsapp", agentId: "chiew", agentName: "Chiew", status: "open", pendingParty: "agent",
  createdAt: T0, endedAt: null, closeReason: null, effort: effort(), sessions: 5, sessionsWithoutResponse: 2, responses: 3,
  focusedNow: [], sendPausedUntil: null,
  struggle: { level: "none", likelyCause: null, likelyCauseLabel: null, signals: [], agentNudge: null, leadNote: null, caveat: "Focus is what was on screen.", since: null, ruleVersion: 1 },
  ...over,
});

export const overview = (over: Partial<MonitoringOverview> = {}): MonitoringOverview => MonitoringOverview.parse({
  generatedAt: T0, scope: "team", world: "telco", trackingEnabled: true,
  totals: { agentsOnline: 2, openInteractions: 4, openByChannel: { whatsapp: 2, live_chat: 1, email: 1 }, focusSec: 3900, activeSec: 750, inactiveFocusSec: 45, sessionsWithoutResponse: 3, switchesPerHour: 7.5, needsHelp: 1, customersWaiting: 2, longestWaitSec: 80 },
  agents: [], interactions: [interaction()], channels: [], recent: [],
  caveat: "Focus is what was on screen. Active handling is what was done. Airis flags a chat only when two or more signals agree, and never on focus time alone.",
  ...over,
});

const session = (id: string, person: string, from: number, to: number | null, responded: boolean) => ({
  id, personId: person.toLowerCase(), personName: person, role: person === "Aisha" ? "Team Lead" : "Agent", surface: person === "Aisha" ? "monitoring" : "workbench",
  chatId: "C-1001", channel: "whatsapp", startedAt: at(from), endedAt: to === null ? null : at(to), endReason: to === null ? "open" : "switched",
  focusSec: (to ?? 600) - from, activeSec: 10, inactiveSec: Math.max(0, (to ?? 600) - from - 10), composeSec: 0, responded, actions: 1,
});

export const detail = (over: Partial<InteractionEffortDetail> = {}): InteractionEffortDetail => InteractionEffortDetail.parse({
  ...interaction(),
  timeline: [session("s1", "Chiew", 30, 90, true), session("s3", "Aisha", 200, 260, false), session("s2", "Chiew", 120, null, false)],
  waits: [{ party: "queue", from: at(0), to: at(30) }, { party: "agent", from: at(30), to: at(100) }, { party: "customer", from: at(100), to: null }],
  ...over,
});
