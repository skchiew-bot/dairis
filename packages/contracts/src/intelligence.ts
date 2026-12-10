import { z } from "zod";
import { InteractionChannel, InteractionEffortDetail, PendingParty, StruggleCause, StruggleLevel } from "./activity";

// =====================================================================================
// Behavioural intelligence, wave 2 (docs/behavioral-intelligence.md): pacing exceptions, pending party,
// burst guard, response validation, message optimization, proactive assistance, Gold Case relevance,
// governance and observability, and the Demo Control Center. Imports only ./activity, never ./index.
// =====================================================================================

const sec = z.number().int().nonnegative();

// ---------- 5.3 Pacing: exceptions and effectiveness ----------

/** Why an agent sends during the cooldown. Each is audited chat.send_pause_override with the reason. */
export const PauseOverrideReason = z.enum(["correction", "urgent_safety", "customer_requested", "essential_information"]);
export type PauseOverrideReason = z.infer<typeof PauseOverrideReason>;
export const PauseOverride = z.object({ reason: PauseOverrideReason, note: z.string().max(200).optional() });

/** GET and PUT /v1/settings/pacing (needs settings.manage to change; audited settings.updated). */
export const PacingSettings = z.object({
  /** Live Chat cooldown in seconds; null means the same as chat timing's sendPauseSec (which WhatsApp uses). 0 to 120. */
  liveChatPauseSec: z.number().int().min(0).max(120).nullable(),
  /** Agents may send during the cooldown with a reason. */
  overridesAllowed: z.boolean(),
  /** Essential content (payment instructions, legal text, a requested link or document) bypasses the cooldown automatically. */
  essentialBypass: z.boolean(),
  /** warn: a send while the customer is still explaining gets one warning (docs section 5.5). off: no guard. */
  burstGuard: z.enum(["off", "warn"]),
  /** A burst is still settling until this long after the customer's last message. 3 to 30. */
  burstSettleSec: z.number().int().min(3).max(30),
  /** Pending party: a dependency wait (internal or external) is overdue after this many minutes. 1 to 240. */
  dependencyAlertMin: z.number().int().min(1).max(240),
});
export type PacingSettings = z.infer<typeof PacingSettings>;
export const PacingSettingsUpdate = PacingSettings.partial();
export const PACING_DEFAULTS: PacingSettings = { liveChatPauseSec: null, overridesAllowed: true, essentialBypass: true, burstGuard: "warn", burstSettleSec: 8, dependencyAlertMin: 10 };


// ---------- 5.4 Pending party ----------

/** How the current pending party was decided. rule: the last-message rule. agent: set by hand. airis: detected from the agent's words. */
export const PendingSource = z.enum(["rule", "agent", "airis"]);
export type PendingSource = z.infer<typeof PendingSource>;

// ---------- 5.5 Burst guard ----------

/** 409 body of POST /v1/chats/{id}/messages while a customer burst is settling. Nothing is written except the audit row chat.burst_guard_warned. Resend with ignoreBurst. */
export const BurstSettlingError = z.object({ code: z.literal("burst_settling"), message: z.string(), settlesAt: z.string(), count: z.number().int().min(2) });
export type BurstSettlingError = z.infer<typeof BurstSettlingError>;

// ---------- 5.6 Contextual response validation ----------

export const ValidationCriterion = z.enum([
  "relevance",
  "completeness",
  "accuracy",
  "redundancy",
  "professionalism",
  "compliance",
  "unauthorized_commitment",
  "survey_solicitation",
  "resolution_contribution",
]);
export type ValidationCriterion = z.infer<typeof ValidationCriterion>;

/** What happens when a criterion is flagged. guide: sent, with guidance. warn: not sent until the agent acknowledges. block: hard stop. */
export const GovernanceAction = z.enum(["off", "guide", "warn", "block"]);
export type GovernanceAction = z.infer<typeof GovernanceAction>;

export const CriterionResult = z.object({
  criterion: ValidationCriterion,
  /** Title Case, e.g. "Unauthorized Commitment". */
  label: z.string(),
  /** not_assessed: no rule applies and no model is configured; never shown as a pass. */
  outcome: z.enum(["pass", "flag", "not_assessed"]),
  /** The configured action; it applies only when outcome is flag. */
  action: GovernanceAction,
  /** Sentence case. Null on pass. */
  reason: z.string().nullable(),
  /** The words in the draft or the conversation behind the flag. */
  evidence: z.string().nullable(),
  /** rule: a deterministic check. model: the configured AI provider. */
  source: z.enum(["rule", "model"]),
});
export type CriterionResult = z.infer<typeof CriterionResult>;

export const ResponseValidation = z.object({
  /** The audit id of chat.response_validated: the AI decision log entry. */
  validationId: z.string(),
  /** The strongest action among flagged criteria; pass when none. */
  verdict: z.enum(["pass", "guide", "warn", "block"]),
  criteria: z.array(CriterionResult),
  /** A compliant rewrite when warned or blocked. Using it needs the agent's approval (useRewrite). */
  rewrite: z.string().nullable(),
  ruleVersion: z.number().int().positive(),
  provider: z.string(),
  model: z.string().nullable(),
  promptVersion: z.string().nullable(),
});
export type ResponseValidation = z.infer<typeof ResponseValidation>;

/** GET and PUT /v1/settings/validation (needs settings.manage to change; audited settings.updated with before and after). */
export const ValidationGovernance = z.object({ actions: z.record(ValidationCriterion, GovernanceAction) });
export type ValidationGovernance = z.infer<typeof ValidationGovernance>;
export const VALIDATION_DEFAULTS: ValidationGovernance = {
  actions: {
    relevance: "warn",
    completeness: "guide",
    accuracy: "warn",
    redundancy: "guide",
    professionalism: "block",
    compliance: "block",
    unauthorized_commitment: "block",
    survey_solicitation: "block",
    resolution_contribution: "guide",
  },
};

// ---------- 5.7 Message optimization ----------

/** recommend: Airis recommends before transmission and the agent decides; nothing is held. hold: the earlier automatic hold and merge. */
export const OptimizationMode = z.enum(["recommend", "hold"]);
export type OptimizationMode = z.infer<typeof OptimizationMode>;

export const OptimizationAdvice = z.object({
  /** The reply_interventions id that keeps the original, the recommendation and, later, the final text. */
  adviceId: z.string(),
  kind: z.enum(["greeting_only", "waiting_note", "fragment", "follow_up"]),
  /** Title Case. */
  title: z.string(),
  /** Sentence case. */
  text: z.string(),
  /** The agent's draft, word for word. */
  original: z.string(),
  /** One complete reply, or null when the advice is to keep writing. */
  recommendation: z.string().nullable(),
  /** true when the recommendation adds or changes words beyond the agent's own: it is sent only with the agent's approval. */
  substantive: z.boolean(),
  /** Facts, figures, conditions and commitments in the original, and whether the recommendation keeps each. */
  preserved: z.array(z.object({ text: z.string(), kept: z.boolean() })),
  /** WhatsApp only: the configured rate for one avoided service message, else 0. */
  estimatedSavingRm: z.number().nonnegative(),
});
export type OptimizationAdvice = z.infer<typeof OptimizationAdvice>;

/** On a send that follows advice. recommended: send the recommendation (approval recorded). original: send as written (an estimated opportunity). combined: the agent rewrote it into one reply (a confirmed avoidance). */
export const AdviceChoice = z.object({ adviceId: z.string(), choice: z.enum(["recommended", "original", "combined"]) });
export type AdviceChoice = z.infer<typeof AdviceChoice>;

/** confirmed: a message that did not go out because the agent took the advice. estimated: an avoidable message that went out. */
export const SavingsSplit = z.object({
  confirmedMessages: z.number().int().nonnegative(),
  confirmedRm: z.number().nonnegative(),
  estimatedMessages: z.number().int().nonnegative(),
  estimatedRm: z.number().nonnegative(),
  ratePerMessageRm: z.number().nonnegative(),
  freePerNumberPerMonth: z.number().int().nonnegative(),
});
export type SavingsSplit = z.infer<typeof SavingsSplit>;

/** GET and PUT /v1/settings/whatsapp-rates (needs settings.manage; audited). */
export const WhatsAppRateSettings = z.object({ ratePerMessageRm: z.number().min(0).max(5), freePerNumberPerMonth: z.number().int().min(0).max(100000) });
export type WhatsAppRateSettings = z.infer<typeof WhatsAppRateSettings>;

// ---------- 5.8 Proactive assistance and 5.9 Gold Case relevance ----------

export const GoldCaseRelevance = z.object({
  /** 0 to 1, two decimals. */
  score: z.number().min(0).max(1),
  /** Sentence case, e.g. "Same category: Broadband fault", "Customer said: \"still no internet\"". */
  reasons: z.array(z.string()),
  /** Approved, live and not past its review date. A case failing this is never recommended. */
  current: z.boolean(),
  /** ISO date the case must be reviewed by. */
  reviewBy: z.string().nullable(),
  version: z.number().int().positive(),
});
export type GoldCaseRelevance = z.infer<typeof GoldCaseRelevance>;

/** Offered by Airis when the struggle level rises, without the agent asking. */
export const AssistOffer = z.object({
  /** The audit id of airis.assist_offered. */
  offerId: z.string(),
  goldCase: z.object({ id: z.string(), title: z.string(), relevance: GoldCaseRelevance }).nullable(),
  playbook: z.object({ id: z.string(), title: z.string(), version: z.number().int().positive() }).nullable(),
  article: z.object({ id: z.string(), title: z.string() }).nullable(),
  /** Step-by-step guidance from the approved playbook, else from the Gold Case's handling lines. */
  steps: z.array(z.string()),
  /** Sentence case: why Airis offered it now. */
  why: z.string(),
});
export type AssistOffer = z.infer<typeof AssistOffer>;

/** POST /v1/chats/{id}/assist/feedback (audited airis.assist_feedback). */
export const AssistFeedback = z.object({ offerId: z.string(), action: z.enum(["opened", "used", "dismissed"]) });
export const AssistFeedbackResponse = z.object({ ok: z.literal(true) });

// ---------- 10. Governance and observability ----------

/** Every request carries x-correlation-id (from the caller when valid, else made by the API) and every response returns it. */
export const CORRELATION_HEADER = "x-correlation-id";
export const CorrelationId = z.string().regex(/^[A-Za-z0-9._:-]{8,80}$/);

export const RouteLatency = z.object({
  method: z.string(),
  route: z.string(),
  count: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
  maxMs: z.number().nonnegative(),
});
export const AiTaskLatency = z.object({
  task: z.string(),
  provider: z.string(),
  calls: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  costRm: z.number().nonnegative(),
});
/** GET /v1/observability/api: the last windowSec of requests (in memory) and AI calls (ai_usage). */
export const ApiHealthReport = z.object({ generatedAt: z.string(), windowSec: z.number().int().positive(), routes: z.array(RouteLatency), ai: z.array(AiTaskLatency) });
export type ApiHealthReport = z.infer<typeof ApiHealthReport>;

export const TraceItem = z.object({
  at: z.string(),
  source: z.enum(["audit", "ai_usage", "request"]),
  action: z.string(),
  actor: z.string().nullable(),
  target: z.string().nullable(),
  /** Sentence case. Never holds a masked field's full value. */
  summary: z.string(),
  latencyMs: z.number().nonnegative().nullable(),
});
/** GET /v1/observability/trace/{correlationId}: everything one request caused, oldest first. */
export const Trace = z.object({ correlationId: z.string(), items: z.array(TraceItem) });
export type Trace = z.infer<typeof Trace>;

/** actorName: the person's display name ("Rina K."), or the actor id when it names no person. */
export const SettingsChange = z.object({ id: z.string(), at: z.string(), actor: z.string(), actorName: z.string().default(""), area: z.string(), before: z.unknown(), after: z.unknown(), correlationId: z.string().nullable() });
/** GET /v1/settings/history: newest first, at most 100. */
export const SettingsHistory = z.object({ changes: z.array(SettingsChange) });
export type SettingsHistory = z.infer<typeof SettingsHistory>;

// ---------- 8. Demo Control Center ----------

export const DemoSetId = z.enum(["email", "live_chat", "whatsapp", "complex"]);
export type DemoSetId = z.infer<typeof DemoSetId>;

export const DemoScenarioSet = z.object({
  id: DemoSetId,
  /** Title Case, e.g. "Scenario B · Live Chat". */
  title: z.string(),
  /** Sentence case. */
  description: z.string(),
  scenarios: z.array(z.object({ scenarioId: z.string(), customerName: z.string(), channel: InteractionChannel, story: z.string() })),
  /** Sentence case, one line per capability the set shows. */
  showcases: z.array(z.string()),
  /** Steps for the presenter, sentence case. */
  steps: z.array(z.string()),
});
export type DemoScenarioSet = z.infer<typeof DemoScenarioSet>;
export const DemoScenarioSets = z.object({ sets: z.array(DemoScenarioSet) });

/** POST /v1/demo/run (needs demo.control; Simulator only, 403 in Live; audited demo.run_started). Resets the Simulator world, then plays the set. */
export const DemoRun = z.object({ setId: DemoSetId });
/**
 * One Simulator scenario in the current run: the chat id it gets this run and the channel route the simulator posts it to.
 * inSet false: not part of the set (the on-demand email customer); it keeps its own channel. order: arrival order within the set.
 */
export const DemoRunChat = z.object({
  scenarioId: z.string(),
  chatId: z.string(),
  customerName: z.string(),
  channel: InteractionChannel,
  inSet: z.boolean(),
  order: z.number().int().nonnegative().nullable(),
  /** The channel has a Pulse Check greeting (the API's channel rules). False for Email: the simulator skips the "Yes, still here." line. */
  pulseCheck: z.boolean(),
});
export type DemoRunChat = z.infer<typeof DemoRunChat>;
export const DemoRunState = z.object({
  setId: DemoSetId.nullable(),
  startedAt: z.string().nullable(),
  /** Seconds the reset took. */
  resetSec: z.number().nonnegative().nullable(),
  /**
   * 0 until the first set is started after pnpm db:reset (the scripted chat ids, C-1001 to C-1005). Each run after that gives every
   * Simulator chat a fresh id (C-1102, C-1202 ...), so the append-only audit and AI rows of an earlier run never attach to this run's chats.
   */
  run: z.number().int().nonnegative().default(0),
  /** Every Simulator scenario's chat id and channel for this run: the set's customers first, in arrival order. */
  chats: z.array(DemoRunChat).default([]),
});
export type DemoRunState = z.infer<typeof DemoRunState>;

/** POST /v1/demo/customer-message (needs demo.control; Simulator only): the presenter types as the customer; it goes through the chat's own channel route. */
export const DemoCustomerMessage = z.object({ chatId: z.string(), text: z.string().min(1).max(4000) });
export const DemoCustomerMessageResponse = z.object({ chatId: z.string(), messageId: z.string(), channel: InteractionChannel, correlationId: z.string() });

export const DemoEventCategory = z.enum(["channel", "behaviour", "airis", "agent", "ai", "governance", "system"]);
export type DemoEventCategory = z.infer<typeof DemoEventCategory>;
export const DemoEvent = z.object({
  id: z.string(),
  at: z.string(),
  category: DemoEventCategory,
  /** The audit action or ai task, e.g. "chat.response_validated". */
  action: z.string(),
  actor: z.string(),
  chatId: z.string().nullable(),
  correlationId: z.string().nullable(),
  /** Sentence case. */
  summary: z.string(),
  latencyMs: z.number().nonnegative().nullable(),
});
export type DemoEvent = z.infer<typeof DemoEvent>;
/** GET /v1/demo/events?after=<id>&limit=: the session world's audit and AI rows as one stream, newest first. */
export const DemoEvents = z.object({ events: z.array(DemoEvent), lastId: z.string().nullable() });
export type DemoEvents = z.infer<typeof DemoEvents>;

/** Re-exported for the Demo Control Center's conversation state column. Every field is computed by the API. */
export const DemoChatState = z.object({
  chatId: z.string(),
  customerName: z.string(),
  channel: InteractionChannel,
  pendingParty: PendingParty.nullable(),
  pendingSource: PendingSource.nullable(),
  pendingSince: z.string().nullable(),
  sendPausedUntil: z.string().nullable(),
  burstCount: z.number().int().nonnegative(),
  /** The chat's section: warm (queued), pulse, active or ended. */
  section: z.enum(["warm", "pulse", "active", "ended"]).default("active"),
  /** Title Case label for section, e.g. "In Queue". */
  sectionLabel: z.string().default(""),
  agentName: z.string().nullable().default(null),
  /** For internal and external: who is being waited on, e.g. "Billing team". */
  pendingNote: z.string().nullable().default(null),
  /** While the customer is still explaining: when the burst counts as settled. */
  burstSettlesAt: z.string().nullable().default(null),
  /** Null while struggle tracking is off or the chat is not open. */
  struggleLevel: StruggleLevel.nullable().default(null),
  struggleSince: z.string().nullable().default(null),
  /** Title Case label for the likely cause, e.g. "Complex Case". */
  struggleCause: z.string().nullable().default(null),
  struggleCauseCode: StruggleCause.nullable().default(null),
  /** The help Airis offered without being asked (5.8), if any. */
  assist: AssistOffer.nullable().default(null),
  /** Who has this chat in focus now, and since when (from the Workbench focus signals). */
  focus: z.array(z.object({ personName: z.string(), since: z.string() })).default([]),
  /** Customer Goes Quiet (Demo) is on: the simulator sends no replies. */
  customerQuiet: z.boolean().default(false),
});
export type DemoChatState = z.infer<typeof DemoChatState>;

/** One line of the customer view: only what the customer saw. Identity-check answers are shown as their label, never the value. */
export const DemoTranscriptLine = z.object({
  id: z.string(),
  /** customer: the customer's own message. company: an agent message or an Airis message to the customer. */
  side: z.enum(["customer", "company"]),
  /** Title Case: "Customer", the agent's name, or "Airis". */
  author: z.string(),
  text: z.string(),
  sentAt: z.string(),
});
export type DemoTranscriptLine = z.infer<typeof DemoTranscriptLine>;

/** GET /v1/demo/chats/{id} (needs demo.control; Simulator only): the selected chat's customer view and state. */
export const DemoChatView = z.object({
  state: DemoChatState,
  transcript: z.array(DemoTranscriptLine),
  /** Email chats: the subject of the customer's first email. Null on other channels. */
  emailSubject: z.string().nullable(),
  /**
   * The chat's Effort to Resolution with its focus timeline and waits, as GET /v1/monitoring/chats/{id} gives it. Served here so a
   * presenter sees it for every Simulator chat, queued ones included, without widening an agent's own Monitoring scope.
   */
  effort: InteractionEffortDetail,
});
export type DemoChatView = z.infer<typeof DemoChatView>;
