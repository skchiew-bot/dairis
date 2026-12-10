/**
 * What the composer shows around a send (docs/behavioral-intelligence.md 5.3 to 5.7): the cooldown exception, the burst guard,
 * response validation and optimization advice. The API decides every outcome; these helpers only sort its answers, keep them
 * beside the draft they belong to and choose the words. No React, no network.
 */
import { BurstSettlingError, SendPausedError, type AdviceChoice, type CriterionResult, type OptimizationAdvice, type PauseOverrideReason, type ResponseValidation } from "@dairis/contracts";
import type { ApiResult } from "../../api/client";
import type { SendMessageResponseT } from "../../api/types";
import { formatSen } from "../quality/waFormat";

// ---------- The send request ----------

/** The wave 2 fields a resend may carry. Each is the agent's own choice, made with a button. */
export type SendExtras = {
  pauseOverride?: { reason: PauseOverrideReason; note?: string };
  ignoreBurst?: boolean;
  acknowledgeWarnings?: boolean;
  advice?: AdviceChoice;
};

/** The note for a pause override, trimmed and cut to the API's 200 characters; left out when empty. */
export function pauseOverrideBody(reason: PauseOverrideReason, note: string): { reason: PauseOverrideReason; note?: string } {
  const n = note.trim().replace(/\s+/g, " ").slice(0, 200);
  return n ? { reason, note: n } : { reason };
}

// ---------- The send answer ----------

export type SendOutcome =
  | { kind: "ok"; data: SendMessageResponseT }
  /** 409 send_paused. overrideReasons is empty when overrides are off. */
  | { kind: "paused"; refusal: SendPausedError }
  /** 409 burst_settling: the customer is still explaining. */
  | { kind: "burst"; refusal: BurstSettlingError }
  | { kind: "failed"; status: number; error: string; unavailable: boolean };

/** Sorts the API's answer to POST /v1/chats/{id}/messages. A 409 body is read with the contract schemas. */
export function sendOutcome(r: ApiResult<SendMessageResponseT>): SendOutcome {
  if (r.ok) return { kind: "ok", data: r.data };
  if (r.status === 409) {
    const burst = BurstSettlingError.safeParse(r.body);
    if (burst.success) return { kind: "burst", refusal: burst.data };
    const paused = SendPausedError.safeParse(r.body);
    if (paused.success) return { kind: "paused", refusal: paused.data };
  }
  return { kind: "failed", status: r.status, error: r.error, unavailable: r.unavailable };
}

/** Whether the line under the composer should also carry the API's message. The cooldown and burst cards show it themselves. */
export const showsOwnCard = (o: SendOutcome): boolean => (o.kind === "paused" && o.refusal.overrideReasons.length > 0) || o.kind === "burst";

// ---------- Validation (5.6) ----------

export type FlagAction = "guide" | "warn" | "block";
export const ACTION_LABEL: Record<FlagAction, string> = { guide: "Guidance", warn: "Warning", block: "Hard Stop" };
/** Pastel for guidance and warning; the hard stop is the bold critical tone (distinct from brand red, never #C8102E). */
export const ACTION_STYLE: Record<FlagAction, { bg: string; ink: string; line: string }> = {
  guide: { bg: "var(--status-info-bg)", ink: "var(--status-info-ink)", line: "var(--purple-200)" },
  warn: { bg: "var(--status-watch-bg)", ink: "var(--status-watch-ink)", line: "#E0A526" },
  block: { bg: "var(--status-critical-bg)", ink: "var(--status-critical-ink)", line: "var(--status-critical-bg)" },
};
export const SOURCE_LABEL: Record<CriterionResult["source"], string> = { rule: "Rule Check", model: "Model Check" };
const RANK: Record<FlagAction, number> = { block: 0, warn: 1, guide: 2 };

export type FlagRow = { criterion: string; label: string; action: FlagAction; actionLabel: string; reason: string | null; evidence: string | null; source: string };
export type ValidationView = {
  verdict: ResponseValidation["verdict"];
  /** One row per flagged criterion, hard stops first. Criteria set to off are never shown. */
  flagged: FlagRow[];
  /** Criteria no rule could decide and no model was configured for. Never counted as a pass. */
  notAssessed: { label: string; note: string }[];
  /** "Checked by Airis · 9 Criteria" (the criteria a rule or a model actually assessed); a Mock provider says so. */
  caption: string;
  rewrite: string | null;
};

export function validationView(v: ResponseValidation): ValidationView {
  const shown = v.criteria.filter((c) => c.action !== "off");
  const flagged = shown
    .filter((c): c is CriterionResult & { action: FlagAction } => c.outcome === "flag" && c.action !== "off")
    .sort((a, b) => RANK[a.action] - RANK[b.action])
    .map((c) => ({ criterion: c.criterion, label: c.label, action: c.action, actionLabel: ACTION_LABEL[c.action], reason: c.reason, evidence: c.evidence, source: SOURCE_LABEL[c.source] }));
  const notAssessed = shown.filter((c) => c.outcome === "not_assessed").map((c) => ({ label: c.label, note: "Needs a model" }));
  const assessed = shown.length - notAssessed.length;
  const caption = [`Checked by Airis · ${assessed} ${assessed === 1 ? "Criterion" : "Criteria"}`, v.provider === "mock" ? "Mock provider" : null].filter(Boolean).join(" · ");
  return { verdict: v.verdict, flagged, notAssessed, caption, rewrite: v.rewrite };
}

/**
 * One line for the existing Message Blocked alert: the other criteria the same check flagged, so a hard stop never stacks a second card
 * above the reply box. Null when nothing else was flagged.
 */
export function alsoFlaggedLine(view: ValidationView): string | null {
  const others = view.flagged.filter((r) => r.action !== "block");
  if (others.length === 0) return null;
  return `Also flagged by Airis: ${others.map((r) => `${r.label} (${r.actionLabel})`).join(" · ")}`;
}

// ---------- Optimization advice (5.7) ----------

export type AdviceView = {
  title: string;
  text: string;
  original: string;
  recommendation: string | null;
  /** The recommendation adds words beyond the agent's own: sending it is the agent's approval. */
  airisWording: boolean;
  preserved: { text: string; kept: boolean }[];
  /** WhatsApp only: the configured rate for one avoided service message. */
  saving: string | null;
};

export function adviceView(a: OptimizationAdvice, channel: string): AdviceView {
  return {
    title: a.title,
    text: a.text,
    original: a.original,
    recommendation: a.recommendation,
    airisWording: !!a.recommendation && a.substantive,
    preserved: a.preserved,
    saving: channel === "whatsapp" && a.estimatedSavingRm > 0 ? `One message fewer saves an estimated ${formatSen(a.estimatedSavingRm)}` : null,
  };
}

// ---------- Countdowns ----------

/** Whole seconds until an API time, never below 0; 0 when the time cannot be read. */
export function secondsTo(iso: string | null | undefined, nowMs: number): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.ceil((t - nowMs) / 1000));
}

// ---------- The composer guard state ----------

/**
 * What the API last said about a draft, kept with the text it belongs to (`anchor`). A card shows only while the reply box holds
 * exactly that text: after a send that went out the anchor is "" (the box empties); after a refusal it is the draft itself.
 */
export type Guards = {
  validation: { v: ResponseValidation; anchor: string; sent: boolean } | null;
  advice: { a: OptimizationAdvice; anchor: string } | null;
  /** Keep Writing: the next send carries advice { adviceId, choice: "combined" }. */
  keptAdviceId: string | null;
  pause: { refusal: SendPausedError; anchor: string } | null;
  burst: { refusal: BurstSettlingError; anchor: string } | null;
  /** A short line after a send that went out during the cooldown. */
  caption: { text: string; anchor: string } | null;
  /** Use Rewrite on a validation hard stop: the agent approved this text, so its send carries useRewrite. */
  approvedRewrite: string | null;
};
export const NO_GUARDS: Guards = { validation: null, advice: null, keptAdviceId: null, pause: null, burst: null, caption: null, approvedRewrite: null };

export type GuardEvent =
  | { type: "reset" }
  /** sentText: the text that went to the API. wasPaused: the cooldown showed when the agent pressed. overrideLabel: the reason chosen. */
  | { type: "sent"; outcome: SendOutcome; sentText: string; wasPaused: boolean; overrideLabel: string | null }
  /** The draft check (POST .../messages/check) answered for this text. */
  | { type: "checked"; text: string; validation: ResponseValidation | null }
  | { type: "keepWriting" }
  | { type: "approveRewrite"; text: string }
  | { type: "dismiss"; card: "validation" | "advice" | "pause" | "burst" | "caption" };

/** The send went out (a message came back): every refusal is over and the box empties. */
const delivered = (o: SendOutcome): o is { kind: "ok"; data: SendMessageResponseT } => o.kind === "ok" && o.data.message !== null;

export function guardReducer(s: Guards, e: GuardEvent): Guards {
  switch (e.type) {
    case "reset": return NO_GUARDS;
    case "keepWriting": return s.advice ? { ...s, keptAdviceId: s.advice.a.adviceId, advice: null } : s;
    case "approveRewrite": return { ...s, approvedRewrite: e.text, validation: null };
    case "dismiss": return { ...s, [e.card]: null };
    case "checked": return { ...s, validation: e.validation ? { v: e.validation, anchor: e.text, sent: false } : s.validation && s.validation.anchor === e.text ? null : s.validation };
    case "sent": {
      const o = e.outcome;
      if (o.kind === "paused") return { ...s, pause: { refusal: o.refusal, anchor: e.sentText }, burst: null };
      if (o.kind === "burst") return { ...s, burst: { refusal: o.refusal, anchor: e.sentText }, pause: null };
      if (o.kind === "failed") return s;
      const r = o.data;
      if (delivered(o)) {
        const caption = e.overrideLabel ? `Sent during the cooldown · ${e.overrideLabel}` : e.wasPaused ? "Essential message · Sent during the cooldown" : null;
        return {
          ...NO_GUARDS,
          validation: r.validation ? { v: r.validation, anchor: "", sent: true } : null,
          caption: caption ? { text: caption, anchor: "" } : null,
        };
      }
      // Nothing went out: advice to decide on, a validation warning or hard stop, or an older refusal (No Next Step, greeting rule).
      return {
        ...s,
        pause: null,
        burst: null,
        caption: null,
        advice: r.optimization ? { a: r.optimization, anchor: e.sentText } : null,
        validation: r.validation ? { v: r.validation, anchor: e.sentText, sent: false } : null,
      };
    }
  }
}

/** The cards to show for the text in the reply box now. A refusal whose time has passed is gone; Send works normally again. */
export function visibleGuards(s: Guards, text: string, nowMs: number) {
  const at = <T extends { anchor: string }>(g: T | null) => (g && g.anchor === text ? g : null);
  const pause = s.pause && secondsTo(s.pause.refusal.pausedUntil, nowMs) > 0 && s.pause.anchor === text ? s.pause : null;
  const burst = s.burst && secondsTo(s.burst.refusal.settlesAt, nowMs) > 0 && s.burst.anchor === text ? s.burst : null;
  return { validation: at(s.validation), advice: at(s.advice), pause, burst, caption: at(s.caption) };
}

/**
 * A card that waits on the agent's choice before anything goes out (the cooldown reasons, the burst guard, advice, or a
 * validation warning or hard stop). While one shows, the composer leaves out the Articulator strip so Send stays on screen.
 */
export function awaitsDecision(v: ReturnType<typeof visibleGuards>): boolean {
  return !!(v.pause && v.pause.refusal.overrideReasons.length > 0) || !!v.burst || !!v.advice || !!(v.validation && !v.validation.sent && v.validation.v.verdict !== "pass" && v.validation.v.verdict !== "guide");
}

/** The extras for an ordinary Send: Keep Writing's advice, and useRewrite when the box holds the rewrite the agent approved. */
export function sendExtrasFor(s: Guards, text: string): { extras: SendExtras; useRewrite: boolean } {
  return {
    extras: s.keptAdviceId ? { advice: { adviceId: s.keptAdviceId, choice: "combined" } } : {},
    useRewrite: !!s.approvedRewrite && s.approvedRewrite === text,
  };
}
