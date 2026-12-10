import type { StruggleAssessment, StruggleCause, StruggleLevel, StruggleSignal } from "@dairis/contracts";
import { fillActivity, type AgentActivityFile } from "@dairis/scenarios";

/**
 * Struggle detection (docs/agent-activity.md section 5). A pure rule engine: facts about one open chat in, level, likely cause and
 * signals out. Thresholds and copy come from agent-activity.yaml.
 */

type StruggleConfig = AgentActivityFile["struggle"];

/** What the API measured for one open chat. Durations are whole seconds. */
export interface StruggleFacts {
  /** The assigned agent's sessions on this chat without a reply since the customer's last message (0 once a reply went out). */
  returnsWithoutReply: number;
  /** The assigned agent's inactive focus on this chat during the current wait on the agent. */
  inactiveFocusSec: number;
  /** The assigned agent's compose time on this chat since the last reply went out. */
  composeSec: number;
  /** Drafts stopped by Message Check or No Next Step in this chat. */
  blockedDrafts: number;
  /** The chat's wait level while it waits on the agent, else null. */
  waitLevel: "ok" | "overdue" | "critical" | null;
  /** How long the customer has waited on the agent, 0 when not waiting. */
  agentWaitSec: number;
  /** The chat's mood (the 9-mood scale), or null. */
  mood: string | null;
  inquiries: number;
  reopened: boolean;
  customerMessages: number;
  /** How long the agent's Waiting for Agent switch has held, or null when it does not apply. */
  internalWaitSec: number | null;
  /** The agent's chat switches within the switch window. */
  recentSwitches: number;
  /** Every slot of the agent is busy and every one of those chats waits on the agent. */
  slotsFullAllWaiting: boolean;
  /** Identity checks were requested and have not passed yet. */
  verificationOpen: boolean;
  /** A reply is held for consolidation. */
  heldReply: boolean;
}

export interface StruggleResult {
  level: StruggleLevel;
  likelyCause: StruggleCause | null;
  signals: StruggleSignal[];
}

/** "2:05", or "1:02:05" from an hour. */
export function clockDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "10 minutes", "1 minute", "90 seconds". */
export function spanLabel(sec: number): string {
  if (sec >= 60 && sec % 60 === 0) {
    const m = sec / 60;
    return `${m} minute${m === 1 ? "" : "s"}`;
  }
  return `${sec} second${sec === 1 ? "" : "s"}`;
}

const BEHAVIOUR = new Set<StruggleSignal["kind"]>(["time", "quality", "workload"]);

/** The signals that fire for these facts, in the order of the spec's table. */
export function struggleSignals(f: StruggleFacts, cfg: StruggleConfig): StruggleSignal[] {
  const t = cfg.thresholds;
  const sg = cfg.signals;
  const out: StruggleSignal[] = [];
  const add = (code: keyof typeof sg, evidence: string) => out.push({ code, kind: sg[code].kind, label: sg[code].label, evidence });
  if (f.returnsWithoutReply >= t.returnsWithoutReply) add("returns_without_reply", fillActivity(sg.returns_without_reply.evidence, { count: f.returnsWithoutReply }));
  if (f.waitLevel !== null && f.inactiveFocusSec >= t.inactiveFocusSec) add("long_inactive_focus", fillActivity(sg.long_inactive_focus.evidence, { duration: clockDuration(f.inactiveFocusSec) }));
  if (f.composeSec >= t.composeSec) add("long_compose", fillActivity(sg.long_compose.evidence, { duration: clockDuration(f.composeSec) }));
  if (f.blockedDrafts >= t.blockedDrafts) add("blocked_drafts", fillActivity(sg.blocked_drafts.evidence, { count: f.blockedDrafts }));
  if (f.waitLevel === "critical") add("critical_wait", fillActivity(sg.critical_wait.evidence, { duration: clockDuration(f.agentWaitSec) }));
  if (f.mood && cfg.negativeMoods.includes(f.mood)) add("negative_mood", fillActivity(sg.negative_mood.evidence, { mood: f.mood.toLowerCase() }));
  const complex = [
    f.inquiries >= t.inquiries ? fillActivity(sg.complex_case.evidenceParts.inquiries, { count: f.inquiries }) : null,
    f.reopened ? sg.complex_case.evidenceParts.reopened : null,
    f.customerMessages >= t.customerMessages ? fillActivity(sg.complex_case.evidenceParts.long, { count: f.customerMessages }) : null,
  ].filter((x): x is string => x !== null);
  if (complex.length) add("complex_case", complex.join(" "));
  if (f.internalWaitSec !== null && f.internalWaitSec >= t.internalWaitSec) add("internal_dependency", fillActivity(sg.internal_dependency.evidence, { duration: clockDuration(f.internalWaitSec) }));
  const juggling = [
    f.recentSwitches >= t.switches ? fillActivity(sg.juggling.evidenceParts.switches, { count: f.recentSwitches, window: spanLabel(t.switchWindowSec) }) : null,
    f.slotsFullAllWaiting ? sg.juggling.evidenceParts.slotsFull : null,
  ].filter((x): x is string => x !== null);
  if (juggling.length) add("juggling", juggling.join(" "));
  return out;
}

/**
 * The level. Prolonged focus alone is never a struggle, and neither is a hard conversation alone: a level needs at least two signals,
 * at least one of them a behaviour signal (time, quality or workload) and at least one of them not a time signal. Then it is help with
 * three or more signals, or when one of the two is a critical customer wait; otherwise watch.
 */
export function levelOf(signals: StruggleSignal[]): StruggleLevel {
  const agree = signals.length >= 2 && signals.some((s) => BEHAVIOUR.has(s.kind)) && signals.some((s) => s.kind !== "time");
  if (!agree) return "none";
  return signals.length >= 3 || signals.some((s) => s.code === "critical_wait") ? "help" : "watch";
}

/**
 * The likely cause, a hypothesis for the Team Lead and never a verdict. In this order: complexity (several inquiries, a reopened case
 * or a long conversation), process friction (internal dependency, identity checks still open, a held reply), workload (juggling), and
 * only then a possible skills gap, when there are quality signals (blocked drafts, long compose) on a case without complexity signals.
 */
export function causeOf(signals: StruggleSignal[], f: Pick<StruggleFacts, "verificationOpen" | "heldReply">): StruggleCause | null {
  const has = (code: string) => signals.some((s) => s.code === code);
  if (has("complex_case")) return "complexity";
  if (has("internal_dependency") || f.verificationOpen || f.heldReply) return "process_friction";
  if (has("juggling")) return "workload";
  if (has("blocked_drafts") || has("long_compose")) return "competency_gap";
  return null;
}

/** The rule engine: signals, level and likely cause (null at level none). */
export function evaluateStruggle(f: StruggleFacts, cfg: StruggleConfig): StruggleResult {
  const signals = struggleSignals(f, cfg);
  const level = levelOf(signals);
  return { level, likelyCause: level === "none" ? null : causeOf(signals, f), signals };
}

export interface AssessmentContext {
  agentNudges: boolean;
  /** When the current level began (null at none). */
  since: string | null;
  agentName: string;
  customerName: string;
}

/** The assessment the API returns: the result with its copy. The caveat is always set. */
export function toAssessment(r: StruggleResult, cfg: StruggleConfig, c: AssessmentContext): StruggleAssessment {
  const flagged = r.level !== "none";
  return {
    level: r.level,
    likelyCause: r.likelyCause,
    likelyCauseLabel: r.likelyCause ? cfg.causes[r.likelyCause] : null,
    signals: r.signals,
    agentNudge: flagged && c.agentNudges ? cfg.agentNudge[r.level as "watch" | "help"] : null,
    leadNote: flagged ? fillActivity(cfg.leadNote[r.level as "watch" | "help"], { agent: c.agentName, customer: c.customerName }) : null,
    caveat: cfg.caveat,
    since: flagged ? c.since : null,
    ruleVersion: cfg.ruleVersion,
  };
}

/** Level none with no signals: for queued and ended chats, and while tracking is off. */
export const noStruggle = (cfg: StruggleConfig): StruggleAssessment => ({ level: "none", likelyCause: null, likelyCauseLabel: null, signals: [], agentNudge: null, leadNote: null, caveat: cfg.caveat, since: null, ruleVersion: cfg.ruleVersion });
