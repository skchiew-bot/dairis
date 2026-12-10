/**
 * Display helpers for Agent Monitoring (docs/agent-activity.md section 8). Every figure comes from the API; these only choose words,
 * colours and bar widths, and move running timers on from the API's own timestamps.
 */
import type { AppState, EffortBreakdown, Event, InteractionChannel, InteractionEffort, MonitoringOverview, PendingParty, StruggleLevel } from "@dairis/contracts";
import type { Tone } from "../../ui";
import { elapsedLabel, secondsBetween } from "../workbench/activityView";

export { elapsedLabel, secondsBetween };

export const CHANNEL_LABEL: Record<InteractionChannel, string> = { whatsapp: "WhatsApp", live_chat: "Live Chat", email: "Email" };
export const CHANNELS: InteractionChannel[] = ["whatsapp", "live_chat", "email"];

/** Accumulated time in words for the KPI tiles: "45 s", "12 min 30 s", "1 h 05 min". */
export function durationWords(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) { const m = Math.floor(s / 60); const r = s % 60; return r && m < 10 ? `${m} min ${r} s` : `${m} min`; }
  const h = Math.floor(s / 3600);
  return `${h} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
}

/** A figure the API counted at generatedAt, moved on by the time since, while it is still running. */
export function liveSeconds(seconds: number, generatedAt: string, nowMs: number, running: boolean): number {
  return running ? seconds + secondsBetween(generatedAt, nowMs) : seconds;
}

/** Whole seconds until an API time, never below 0. */
export function secondsUntil(iso: string | null | undefined, nowMs: number): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.ceil((t - nowMs) / 1000));
}

// ---------- Scope ----------

export type SectionTitles = { kpis: string; agents: string; interactions: string; channels: string; recent: string };
/** A Team Lead sees the team; anyone else sees only their own figures, titled as theirs. */
export function sectionTitles(scope: MonitoringOverview["scope"]): SectionTitles {
  return scope === "self"
    ? { kpis: "Your Figures Today", agents: "Your Activity", interactions: "Your Interactions", channels: "Your Effort by Channel", recent: "Your Recent Activity" }
    : { kpis: "Team Figures Today", agents: "Agents", interactions: "Interactions", channels: "Effort by Channel", recent: "Recent Activity" };
}

// ---------- States and labels ----------

export type PillView = { tone: Tone; label: string; blink?: boolean };

/** help is the bold critical tone and may blink (the administrator's Blinking Alerts setting decides); watch is pastel amber. Never brand red. */
export function struggleView(level: StruggleLevel): PillView | null {
  if (level === "help") return { tone: "critical", label: "Needs Help", blink: true };
  if (level === "watch") return { tone: "watch", label: "Watch" };
  return null;
}

export const APP_STATE: Record<AppState, PillView> = {
  focused: { tone: "ok", label: "Focused" },
  visible_unfocused: { tone: "info", label: "Visible, Not Focused" },
  hidden: { tone: "neutral", label: "Hidden" },
  not_seen: { tone: "neutral", label: "Not Seen" },
};

export const AGENT_STATUS: Record<"available" | "offline", PillView> = { available: { tone: "ok", label: "Available" }, offline: { tone: "neutral", label: "Offline" } };

const PARTY: Record<PendingParty, string> = { agent: "Agent", customer: "Customer", internal: "Internal Team", external: "External Party" };
/** Who the interaction waits on now. Queued and ended interactions wait on nobody. */
export function pendingLabel(i: Pick<InteractionEffort, "status" | "pendingParty">): string {
  if (i.status === "queued") return "In Queue";
  if (i.status === "ended") return "Ended";
  return i.pendingParty ? PARTY[i.pendingParty] : "–";
}
export const pendingTone = (i: Pick<InteractionEffort, "status" | "pendingParty">): Tone =>
  i.status !== "open" ? "neutral" : i.pendingParty === "agent" ? "watch" : i.pendingParty === "internal" || i.pendingParty === "external" ? "info" : "neutral";
/** Drawer pill: "Waiting on Agent" while open; "In Queue" or "Ended" otherwise. */
export const pendingPill = (i: Pick<InteractionEffort, "status" | "pendingParty">): string =>
  i.status === "open" && i.pendingParty ? `Waiting on ${PARTY[i.pendingParty]}` : pendingLabel(i);

/** "12 · 3 without reply"; just "12" when every session had a reply. */
export const sessionsLabel = (sessions: number, withoutReply: number): string => (withoutReply > 0 ? `${sessions} · ${withoutReply} without reply` : String(sessions));

/** One decimal, as the API rounds it. */
export const perHour = (n: number): string => n.toFixed(1);

// ---------- KPI row ----------

export type KpiTile = { key: string; label: string; value: string; note: string; status?: PillView };

/** The KPI row. Agents Online is a team figure; an agent's own view leaves it out. Longest Customer Wait ticks while someone waits. */
export function kpiTiles(o: MonitoringOverview, nowMs: number): KpiTile[] {
  const t = o.totals;
  const byChannel = CHANNELS.map((c) => `${CHANNEL_LABEL[c]} ${t.openByChannel[c]}`).join(" · ");
  const longest = liveSeconds(t.longestWaitSec, o.generatedAt, nowMs, t.customersWaiting > 0);
  const tiles: KpiTile[] = [
    { key: "agentsOnline", label: "Agents Online", value: String(t.agentsOnline), note: "Available now" },
    { key: "openInteractions", label: "Open Interactions", value: String(t.openInteractions), note: byChannel },
    { key: "focus", label: "Focus Time", value: durationWords(t.focusSec), note: "Observed · Chat on screen" },
    { key: "active", label: "Active Handling", value: durationWords(t.activeSec), note: "Confirmed · Input, replies, actions" },
    { key: "inactive", label: "Inactive Focus", value: durationWords(t.inactiveFocusSec), note: "On screen, nothing confirmed" },
    { key: "noResponse", label: "Sessions Without Response", value: String(t.sessionsWithoutResponse), note: "Opened, no reply sent" },
    { key: "switches", label: "Switches per Hour", value: perHour(t.switchesPerHour), note: "Per hour of focus" },
    { key: "needsHelp", label: "Chats Needing Help", value: String(t.needsHelp), note: "Two or more signals agree", status: t.needsHelp > 0 ? { tone: "critical", label: "Needs Help", blink: true } : undefined },
    { key: "longestWait", label: "Longest Customer Wait", value: t.customersWaiting > 0 ? elapsedLabel(longest) : "–", note: t.customersWaiting === 1 ? "1 customer waiting" : `${t.customersWaiting} customers waiting` },
  ];
  return o.scope === "self" ? tiles.filter((x) => x.key !== "agentsOnline") : tiles;
}

// ---------- Effort to Resolution bar ----------

/**
 * Colours for the Effort to Resolution bar, by the job they do. Handling is one purple ramp (dark: confirmed, light: observed only).
 * The waits lane: grey queue, orange for the customer waiting on the agent side with a darker orange step for the internal part
 * of that wait, aqua for waiting on the customer. Checked with the dataviz validator: adjacent and all-pairs CVD and
 * normal-vision separation pass; orange and aqua sit under 3:1 on white, so every value is also printed in the breakdown table.
 */
export const EFFORT_COLOUR = { active: "#5D3FD3", inactive: "#B9ADEB", queue: "#878789", agent: "#F47230", internal: "#A8481A", external: "#C2549A", customer: "#00B894" } as const;
export type EffortKey = keyof typeof EFFORT_COLOUR;
export type EffortPart = { key: EffortKey; label: string; sec: number; colour: string };

/** Sentence case: these are legend and tooltip text, as on the Quality and ROI charts. */
export const EFFORT_LABEL: Record<EffortKey, string> = {
  active: "Active handling",
  inactive: "Inactive focus",
  queue: "Queue",
  agent: "Waiting on agent",
  internal: "Internal dependency",
  external: "External dependency",
  customer: "Waiting on customer",
};

const part = (key: EffortKey, sec: number): EffortPart => ({ key, label: EFFORT_LABEL[key], sec: Math.max(0, sec), colour: EFFORT_COLOUR[key] });

/**
 * Two lanes on one time scale. Handling: active handling and inactive focus (people's time on screen).
 * Waiting: queue, then the customer's wait split by who it was on (agent, internal team, external party), then waiting on the customer (the chat's own clock).
 * They are drawn apart because focus happens while the customer waits; stacking them together would count that time twice.
 */
export function effortLanes(e: EffortBreakdown): { handling: EffortPart[]; waiting: EffortPart[] } {
  return {
    handling: [part("active", e.activeSec), part("inactive", e.inactiveFocusSec)],
    waiting: [part("queue", e.queueSec), part("agent", e.agentWaitSec), part("internal", e.internalWaitSec), part("external", e.externalWaitSec), part("customer", e.waitingOnCustomerSec)],
  };
}

const laneTotal = (parts: EffortPart[]) => parts.reduce((n, p) => n + p.sec, 0);
/** One scale for every bar in a table, so rows compare: the longest lane of any row. Never 0. */
export function effortScale(rows: EffortBreakdown[]): number {
  let max = 0;
  for (const r of rows) {
    const l = effortLanes(r);
    max = Math.max(max, laneTotal(l.handling), laneTotal(l.waiting));
  }
  return max > 0 ? max : 1;
}

/** Width of each part as a percentage of the scale. A part at 0 draws nothing. */
export function partWidths(parts: EffortPart[], scale: number): { part: EffortPart; pct: number }[] {
  return parts.filter((p) => p.sec > 0).map((p) => ({ part: p, pct: scale > 0 ? Math.min(100, (p.sec / scale) * 100) : 0 }));
}

/** The bar's accessible name: every part and its time. */
export function effortSummary(e: EffortBreakdown): string {
  const l = effortLanes(e);
  const list = (parts: EffortPart[]) => parts.map((p) => `${p.label.toLowerCase()} ${elapsedLabel(p.sec)}`).join(", ");
  return `Effort to Resolution ${elapsedLabel(e.effortSec)}. Handling: ${list(l.handling)}. Waiting: ${list(l.waiting)}.`;
}

/** Every Effort to Resolution figure as label and value, for the table under the bar in the drawer. */
export function effortRows(e: EffortBreakdown): { key: string; label: string; value: string; note: string; colour?: string }[] {
  return [
    { key: "effort", label: "Effort to Resolution", value: elapsedLabel(e.effortSec), note: "Active handling by everyone, each person counted once" },
    { key: "focus", label: "Focus Time", value: elapsedLabel(e.focusSec), note: "Observed: the chat was on screen" },
    { key: "active", label: "Active Handling", value: elapsedLabel(e.activeSec), note: "Confirmed: input, replies and actions", colour: EFFORT_COLOUR.active },
    { key: "inactive", label: "Inactive Focus", value: elapsedLabel(e.inactiveFocusSec), note: "On screen with nothing confirmed", colour: EFFORT_COLOUR.inactive },
    { key: "compose", label: "Compose Time", value: elapsedLabel(e.composeSec), note: "Writing replies" },
    { key: "queue", label: "Queue Time", value: elapsedLabel(e.queueSec), note: "First message to assignment", colour: EFFORT_COLOUR.queue },
    { key: "customerWait", label: "Customer Waiting", value: elapsedLabel(e.customerWaitSec), note: "Waiting on the company side after assignment" },
    { key: "agentWait", label: "Of Which Waiting on Agent", value: elapsedLabel(e.agentWaitSec), note: "The agent owed the next reply", colour: EFFORT_COLOUR.agent },
    { key: "internal", label: "Of Which Internal Dependency", value: elapsedLabel(e.internalWaitSec), note: "Waiting on another team", colour: EFFORT_COLOUR.internal },
    { key: "external", label: "Of Which External Dependency", value: elapsedLabel(e.externalWaitSec), note: "Waiting on a courier, bank, technician or partner", colour: EFFORT_COLOUR.external },
    { key: "onCustomer", label: "Waiting on Customer", value: elapsedLabel(e.waitingOnCustomerSec), note: "Waiting for the customer's reply", colour: EFFORT_COLOUR.customer },
    { key: "escalation", label: "Escalation Effort", value: elapsedLabel(e.escalationSec), note: "Focus by a Team Lead or QA Reviewer" },
    { key: "multiAgent", label: "Multi-Agent Effort", value: elapsedLabel(e.multiAgentSec), note: "Focus by agents other than the assigned agent" },
    { key: "elapsed", label: "Total Elapsed", value: elapsedLabel(e.elapsedSec), note: "First customer message to close, or to now" },
  ];
}

// ---------- Effort by Channel ----------

/** Bar width for a channel figure against the largest in its column. */
export const columnPct = (value: number, values: number[]): number => {
  const max = Math.max(0, ...values);
  return max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
};

// ---------- Interactions filter ----------

export type InteractionFilter = "open" | "ended" | "all";
export function filterInteractions(rows: InteractionEffort[], f: InteractionFilter): InteractionEffort[] {
  if (f === "all") return rows;
  return rows.filter((r) => (f === "ended" ? r.status === "ended" : r.status !== "ended"));
}

// ---------- Refetch ----------

/** The events that change what Agent Monitoring shows. Any of them refetches, debounced. */
export function isMonitoringEvent(e: Pick<Event, "type">): boolean {
  return e.type === "activity.updated" || e.type === "airis.struggle_changed" || e.type.startsWith("chat.") || e.type === "message.received"
    || e.type === "agent.status_changed" || e.type === "reply.hold_changed";
}

/** Runs fn once, ms after the last call. */
export function debounce(fn: () => void, ms: number): { call: () => void; cancel: () => void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  return {
    call: () => { clearTimeout(t); t = setTimeout(fn, ms); },
    cancel: () => clearTimeout(t),
  };
}
