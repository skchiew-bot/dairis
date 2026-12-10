/**
 * Copy and form handling for the wave 2 Settings cards (docs/behavioral-intelligence.md 5.3, 5.6 and 5.7). The API validates every
 * value and its 400 message is shown as it is; these helpers only turn form text into the request body and choose the words.
 */
import type { GovernanceAction, OptimizationMode, PacingSettings, ValidationCriterion, WhatsAppRateSettings } from "@dairis/contracts";

// ---------- Response Validation ----------

/** One row per criterion, in the brief's order. Labels Title Case, captions sentence case. */
export const CRITERIA: { key: ValidationCriterion; label: string; caption: string }[] = [
  { key: "relevance", label: "Relevance", caption: "The reply answers what the customer asked." },
  { key: "completeness", label: "Completeness", caption: "Every customer question since the last reply is addressed." },
  { key: "accuracy", label: "Accuracy", caption: "Prices, amounts, durations and dates match the case facts and the article." },
  { key: "redundancy", label: "Redundancy", caption: "The reply does not repeat an earlier message." },
  { key: "professionalism", label: "Professionalism", caption: "No unprofessional language." },
  { key: "compliance", label: "Compliance", caption: "No sensitive data, abusive or legal-risk wording." },
  { key: "unauthorized_commitment", label: "Unauthorized Commitment", caption: "No promise the company cannot confirm." },
  { key: "survey_solicitation", label: "Survey Solicitation", caption: "No asking for a score, stars or a good rating." },
  { key: "resolution_contribution", label: "Resolution Contribution", caption: "The reply answers or sets a next step, not a greeting alone." },
];

export const ACTION_OPTIONS: { value: GovernanceAction; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "guide", label: "Guidance" },
  { value: "warn", label: "Warning" },
  { value: "block", label: "Hard Stop" },
];

/** Criteria whose action differs from what was saved, so Save can say how many change. */
export function changedCriteria(saved: Record<string, GovernanceAction>, form: Record<string, GovernanceAction>): ValidationCriterion[] {
  return CRITERIA.map((c) => c.key).filter((k) => saved[k] !== form[k]);
}

// ---------- Conversation Pacing ----------

export type PacingForm = {
  /** Live Chat uses chat timing's sendPauseSec (as WhatsApp does) while this is on. */
  sameAsWhatsApp: boolean;
  liveChatPauseSec: string;
  overridesAllowed: boolean;
  essentialBypass: boolean;
  burstGuard: boolean;
  burstSettleSec: string;
  dependencyAlertMin: string;
};

export const pacingForm = (s: PacingSettings): PacingForm => ({
  sameAsWhatsApp: s.liveChatPauseSec === null,
  liveChatPauseSec: s.liveChatPauseSec === null ? "" : String(s.liveChatPauseSec),
  overridesAllowed: s.overridesAllowed,
  essentialBypass: s.essentialBypass,
  burstGuard: s.burstGuard === "warn",
  burstSettleSec: String(s.burstSettleSec),
  dependencyAlertMin: String(s.dependencyAlertMin),
});

const num = (t: string): number => (t.trim() === "" ? Number.NaN : Number(t));

/**
 * The PUT body. An empty Live Chat cooldown while it is not the same as WhatsApp is asked for here, because null means "same as
 * WhatsApp" to the API; every range is the API's to check.
 */
export function pacingBody(f: PacingForm): { ok: true; body: PacingSettings } | { ok: false; error: string } {
  if (!f.sameAsWhatsApp && f.liveChatPauseSec.trim() === "") return { ok: false, error: "Enter the Live Chat cooldown in seconds, or choose the same as WhatsApp." };
  return {
    ok: true,
    body: {
      liveChatPauseSec: f.sameAsWhatsApp ? null : num(f.liveChatPauseSec),
      overridesAllowed: f.overridesAllowed,
      essentialBypass: f.essentialBypass,
      burstGuard: f.burstGuard ? "warn" : "off",
      burstSettleSec: num(f.burstSettleSec),
      dependencyAlertMin: num(f.dependencyAlertMin),
    },
  };
}

// ---------- Message Optimization ----------

/** The card caption. Recommend never holds a message back. */
export const OPTIMIZATION_CAPTION = "How Airis treats a reply that could be combined with the next one · Recommend holds nothing";

export const MODE_OPTIONS: { value: OptimizationMode; label: string; caption: string }[] = [
  { value: "recommend", label: "Recommend", caption: "Airis advises before a reply goes out, and the agent decides what is sent." },
  { value: "hold", label: "Automatic Hold", caption: "The earlier automatic hold: quick follow-ups wait a few seconds and go out merged." },
];

// ---------- WhatsApp Rates ----------

export type RatesForm = { ratePerMessageRm: string; freePerNumberPerMonth: string };
export const ratesForm = (s: WhatsAppRateSettings): RatesForm => ({ ratePerMessageRm: String(s.ratePerMessageRm), freePerNumberPerMonth: String(s.freePerNumberPerMonth) });
export const ratesBody = (f: RatesForm): WhatsAppRateSettings => ({ ratePerMessageRm: num(f.ratePerMessageRm), freePerNumberPerMonth: num(f.freePerNumberPerMonth) });

// ---------- Shared ----------

/** Words for a failed load or save. 403: the person may read but not change settings. */
export function settingsError(r: { status: number; error: string; unavailable: boolean }, what: string): string {
  if (r.status === 403) return "Changing these settings needs the Manage Settings permission.";
  if (r.unavailable) return `${what} are not available yet.`;
  return r.error;
}
