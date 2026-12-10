import { EMOTIONS, type StruggleAssessment, type StruggleCause, type StruggleLevel, type StruggleSignal } from "@dairis/contracts";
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
  /** How long the chat has waited on an internal team (the switch, set by the agent or read by Airis), or null when it does not. */
  internalWaitSec: number | null;
  /** The agent's chat switches within the switch window. */
  recentSwitches: number;
  /** Every slot of the agent is busy and every one of those chats waits on the agent. */
  slotsFullAllWaiting: boolean;
  /** Identity checks were requested and have not passed yet. */
  verificationOpen: boolean;
  /** A reply is held for consolidation. */
  heldReply: boolean;
  /** Rule version 2 (docs/behavioral-intelligence.md 5.8). The assigned agent's focus on this chat (every tab counted once). */
  focusSec: number;
  /** What that focus is measured against: the median of comparable ended chats when there are enough, else the YAML baseline. */
  focusNorm: FocusNorm;
  /** Customer questions since the agent's last reply, and how long ago the oldest of them was asked. */
  unansweredQuestions: number;
  oldestQuestionSec: number;
  /** Accuracy or completeness flags from Response Validation in this chat. */
  qualityFlags: number;
  /** Replies rewritten with Articulate in this chat. */
  articulations: number;
  /** The mood changes the engine made, oldest first (the 9-mood scale). */
  moods: string[];
}

export interface FocusNorm {
  basis: "median" | "baseline";
  /** The median focus of the comparable ended chats, or the baseline. */
  referenceSec: number;
  /** Ended chats of the same category with focus to compare. */
  comparables: number;
  /** The category as the evidence names it ("Broadband", or the default label). */
  category: string;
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
    f.slotsFullAllWaiting ? fillActivity(sg.juggling.evidenceParts.slotsFull, { duration: spanLabel(t.slotsFullWaitSec) }) : null,
  ].filter((x): x is string => x !== null);
  if (juggling.length) add("juggling", juggling.join(" "));
  // Rule version 2.
  const n = f.focusNorm;
  const limitSec = n.basis === "median" ? n.referenceSec * t.focusMultiple : n.referenceSec;
  if (n.referenceSec > 0 && f.focusSec > limitSec) {
    const ep = sg.excessive_focus.evidenceParts;
    add(
      "excessive_focus",
      n.basis === "median"
        ? fillActivity(ep.median, { duration: clockDuration(f.focusSec), multiple: t.focusMultiple, reference: clockDuration(n.referenceSec), category: n.category, count: n.comparables })
        : fillActivity(ep.baseline, { duration: clockDuration(f.focusSec), category: n.category, reference: clockDuration(n.referenceSec), count: t.focusComparables }),
    );
  }
  if (f.unansweredQuestions >= t.unresolvedQuestions || (f.unansweredQuestions > 0 && f.oldestQuestionSec >= t.unresolvedQuestionAgeSec))
    add("unresolved_questions", fillActivity(sg.unresolved_questions.evidence, { count: f.unansweredQuestions, duration: clockDuration(f.oldestQuestionSec) }));
  const gap = [
    f.qualityFlags >= t.knowledgeFlags ? fillActivity(sg.knowledge_gap.evidenceParts.flags, { count: f.qualityFlags }) : null,
    f.articulations >= t.articulations ? fillActivity(sg.knowledge_gap.evidenceParts.articulated, { count: f.articulations }) : null,
  ].filter((x): x is string => x !== null);
  if (gap.length) add("knowledge_gap", gap.join(" "));
  const rise = risingFrustration(f.moods, t.moodReadings, t.moodSteps);
  if (rise) add("rising_frustration", fillActivity(sg.rising_frustration.evidence, { from: rise.from.toLowerCase(), to: rise.to.toLowerCase() }));
  return out;
}

const moodRank = (mood: string) => (EMOTIONS as readonly string[]).indexOf(mood);

/**
 * Rising frustration: within the last `readings` moods, the latest is at least `steps` places worse on the 9-mood scale (worst first)
 * than the best mood before it. Unknown moods are ignored.
 */
export function risingFrustration(moods: string[], readings: number, steps: number): { from: string; to: string } | null {
  const known = moods.filter((m) => moodRank(m) >= 0).slice(-readings);
  const to = known.at(-1);
  if (!to || known.length < 2) return null;
  const from = known.slice(0, -1).reduce((best, m) => (moodRank(m) > moodRank(best) ? m : best));
  return moodRank(from) - moodRank(to) >= steps ? { from, to } : null;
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
 * only then a possible skills gap, when there are quality signals (blocked drafts, long compose, a possible knowledge gap) on a case
 * without complexity signals.
 */
export function causeOf(signals: StruggleSignal[], f: Pick<StruggleFacts, "verificationOpen" | "heldReply">): StruggleCause | null {
  const has = (code: string) => signals.some((s) => s.code === code);
  if (has("complex_case")) return "complexity";
  if (has("internal_dependency") || f.verificationOpen || f.heldReply) return "process_friction";
  if (has("juggling")) return "workload";
  if (has("blocked_drafts") || has("long_compose") || has("knowledge_gap")) return "competency_gap";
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
