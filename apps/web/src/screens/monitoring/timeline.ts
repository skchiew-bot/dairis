/**
 * Geometry for the focus timeline in the interaction drawer: one lane per person, each focus session placed by its own times,
 * the chat's waits in a lane beneath, and a time axis. Positions only; every time comes from the API.
 */
import type { FocusSession, InteractionEffortDetail, WaitSpan } from "@dairis/contracts";
import { timeLabel, timeLabelSeconds } from "../shared/load";
import { EFFORT_COLOUR, EFFORT_LABEL, elapsedLabel } from "./monitoringView";

export type TimelineSession = { id: string; x: number; w: number; responded: boolean; label: string };
export type TimelineLane = { personId: string; name: string; role: string; sessions: TimelineSession[] };
export type TimelineWait = { key: string; x: number; w: number; colour: string; label: string };
export type TimelineTick = { x: number; label: string };
export type TimelineModel = { lanes: TimelineLane[]; waits: TimelineWait[]; ticks: TimelineTick[]; nowX: number | null; empty: boolean };

/** The smallest step that keeps the axis to five labels or fewer. */
const STEPS_SEC = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400];
export function tickStepSec(spanSec: number, maxTicks = 5): number {
  for (const s of STEPS_SEC) if (spanSec / s <= maxTicks) return s;
  return STEPS_SEC[STEPS_SEC.length - 1];
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};
/** A mark is never thinner than this, so a short session still shows. */
const MIN_W = 2;

const WAIT_KEY: Record<WaitSpan["party"], "queue" | "agent" | "internal" | "external" | "customer"> = { queue: "queue", agent: "agent", internal: "internal", external: "external", customer: "customer" };

function sessionLabel(s: FocusSession, endMs: number): string {
  const end = s.endedAt ? timeLabelSeconds(s.endedAt) : "now";
  return `${s.personName}: ${timeLabelSeconds(s.startedAt)} to ${end}. Focus ${elapsedLabel(s.focusSec)}, active ${elapsedLabel(s.activeSec)}. ${s.responded ? "Replied" : "No reply"} in this session.${s.endedAt ? "" : ` Open for ${elapsedLabel(Math.round((endMs - Date.parse(s.startedAt)) / 1000))}.`}`;
}

/**
 * Lays the detail out on a plot `plotWidth` wide. The time range runs from the chat's first moment (created, first session or first wait)
 * to its end, or to now while it is open. Lanes keep the order people first looked at the chat.
 */
export function timelineModel(d: Pick<InteractionEffortDetail, "createdAt" | "endedAt" | "status" | "timeline" | "waits">, nowMs: number, plotWidth: number): TimelineModel {
  const starts = [ms(d.createdAt), ...d.timeline.map((s) => ms(s.startedAt)), ...d.waits.map((w) => ms(w.from))].filter((x): x is number => x !== null);
  const open = d.status !== "ended";
  const endCandidates = [open ? nowMs : ms(d.endedAt), ...d.timeline.map((s) => ms(s.endedAt)), ...d.waits.map((w) => ms(w.to))].filter((x): x is number => x !== null);
  if (starts.length === 0) return { lanes: [], waits: [], ticks: [], nowX: null, empty: true };
  const start = Math.min(...starts);
  const end = Math.max(start + 1000, ...endCandidates);
  const span = end - start;
  const x = (t: number) => ((Math.min(Math.max(t, start), end) - start) / span) * plotWidth;
  const place = (from: number, to: number) => { const a = x(from); return { x: a, w: Math.max(MIN_W, x(to) - a) }; };

  const lanes: TimelineLane[] = [];
  const byPerson = new Map<string, TimelineLane>();
  const sorted = [...d.timeline].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  for (const s of sorted) {
    let lane = byPerson.get(s.personId);
    if (!lane) { lane = { personId: s.personId, name: s.personName, role: s.role, sessions: [] }; byPerson.set(s.personId, lane); lanes.push(lane); }
    const from = Date.parse(s.startedAt);
    const to = ms(s.endedAt) ?? (open ? nowMs : end);
    lane.sessions.push({ id: s.id, ...place(from, to), responded: s.responded, label: sessionLabel(s, to) });
  }

  const waits: TimelineWait[] = d.waits.map((w, i) => {
    const from = ms(w.from) ?? start;
    const to = ms(w.to) ?? (open ? nowMs : end);
    const key = WAIT_KEY[w.party];
    return { key: `${w.party}-${i}`, ...place(from, to), colour: EFFORT_COLOUR[key], label: `${EFFORT_LABEL[key]}: ${timeLabelSeconds(w.from)} to ${w.to ? timeLabelSeconds(w.to) : "now"}, ${elapsedLabel(Math.round((to - from) / 1000))}.` };
  });

  const step = tickStepSec(span / 1000) * 1000;
  const ticks: TimelineTick[] = [];
  for (let t = Math.ceil(start / step) * step; t <= end; t += step) {
    const iso = new Date(t).toISOString();
    ticks.push({ x: x(t), label: step < 60_000 ? timeLabelSeconds(iso) : timeLabel(iso) });
  }

  return { lanes, waits, ticks, nowX: open ? x(nowMs) : null, empty: d.timeline.length === 0 && d.waits.length === 0 };
}
