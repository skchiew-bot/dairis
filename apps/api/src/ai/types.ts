import { z } from "zod";
import { ArticulatorStyle, CaseCheck, Emotion, MessageCheck, PlaybookDifference, PlaybookDraft, Risk, SurveyInsight } from "@dairis/contracts";

/** Every Airis judgement is one of these tasks. survey_insight and evaluate are Phase 5; play_customer is Phase 7 (free-text mode). */
export const AIRIS_TASKS = ["handover_summary", "message_check", "abuse_detect", "emotion", "suggest_reply", "case_check", "survey_insight", "evaluate", "play_customer", "survey_reply", "playbook_draft", "context_analysis", "articulate", "articulate_custom"] as const;
export type AirisTask = (typeof AIRIS_TASKS)[number];

export type AirisRoute = "distilled_only" | "reference_model" | "human_reviewer";

export interface AirisRunResult<T> {
  output: T;
  confidence: number;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costRm: number;
  latencyMs: number;
  /** Input tokens served from the provider's prompt cache (included in tokensIn, priced at 10% of the input rate). 0 when none. */
  tokensCached?: number;
  /** Why the result is low confidence when a real provider could not answer (a fixed code such as timeout or invalid_json). Never provider text. */
  note?: string;
  /** The version of the task's prompt (prompts.ts promptVersion; the Mock reports mock-<hash>). The AI service fills it in when a provider leaves it out. */
  promptVersion?: string;
}

/** The one interface every provider (mock, openai, anthropic) implements. The key stays in the API process. */
export interface AirisModel {
  readonly provider: "mock" | "openai" | "anthropic";
  readonly model: string;
  run<T>(task: AirisTask, input: unknown, schema: z.ZodType<T>): Promise<AirisRunResult<T>>;
}

// ---- task inputs ----
export interface ScenarioInput {
  /** Scenario id (e.g. "nadia-roaming"), or null for a chat with no script. */
  scenarioId: string | null;
  /** Scenario step the chat is at. */
  step: number;
}
export interface MessageCheckInput extends ScenarioInput {
  text: string;
}
export interface AbuseInput extends ScenarioInput {
  text: string;
}

// ---- task outputs (zod; real providers validate against the same schemas) ----
export const HandoverOut = z.object({ path: z.string(), summary: z.string(), intent: z.string(), language: z.string() });
export type HandoverOut = z.infer<typeof HandoverOut>;
/**
 * Response validation (docs/behavioral-intelligence.md 5.6): a real provider also judges the criteria no rule can fully decide.
 * flag false means the model assessed it and found nothing. The Mock provider leaves criteria out, so those criteria are not assessed.
 */
export const MODEL_CRITERIA = ["relevance", "completeness", "accuracy", "survey_solicitation", "resolution_contribution"] as const;
export type ModelCriterion = (typeof MODEL_CRITERIA)[number];
export const ModelCriterionFlag = z.object({ flag: z.boolean(), reason: z.string().max(300).optional(), evidence: z.string().max(300).optional() });
export const MessageCheckOut = MessageCheck.extend({ criteria: z.object(Object.fromEntries(MODEL_CRITERIA.map((c) => [c, ModelCriterionFlag])) as Record<ModelCriterion, typeof ModelCriterionFlag>).partial().optional() });
export type MessageCheckOut = z.infer<typeof MessageCheckOut>;
export const AbuseOut = z.object({ abusive: z.boolean(), severity: z.enum(["none", "low", "high"]) });
export type AbuseOut = z.infer<typeof AbuseOut>;
export const EmotionOut = z.object({ emotion: Emotion });
export type EmotionOut = z.infer<typeof EmotionOut>;
export const SuggestOut = z.object({ reply: z.string() });
export type SuggestOut = z.infer<typeof SuggestOut>;
/** LM1/LM2: the rolling summary of a chat, made once per customer message. */
export const ContextAnalysisOut = z.object({ summary: z.string(), intent: z.string(), language: z.string() });
export type ContextAnalysisOut = z.infer<typeof ContextAnalysisOut>;
/** Articulator AI: versions of an agent draft written for how this customer reads. The real provider only; the Mock provider uses the rules. */
export const ArticulateOut = z.object({ versions: z.array(z.object({ style: ArticulatorStyle, text: z.string() })) });
export type ArticulateOut = z.infer<typeof ArticulateOut>;
/** Articulate (docs/articulate-button.md section 6): the agent's draft rewritten in the chosen language, tone and level. The real provider only. */
export const ArticulateCustomOut = z.object({ text: z.string() });
export type ArticulateCustomOut = z.infer<typeof ArticulateCustomOut>;
export const CaseCheckOut = CaseCheck.extend({ verdict: z.string(), tone: z.string() });
export type CaseCheckOut = z.infer<typeof CaseCheckOut>;

// ---- Phase 5: survey_insight and evaluate ----
export interface SurveyInsightInput {
  /** The survey id (scripted replies are matched by it first, then by their text). */
  surveyId: string | null;
  /** The customer's reply text. */
  text: string;
}
export const SurveyInsightOut = SurveyInsight;
export type SurveyInsightOut = z.infer<typeof SurveyInsightOut>;

export interface EvaluateInput {
  surveyId: string | null;
  source: "survey" | "post_call" | "live";
  channel: string;
  ticketId: string | null;
  score: number | null;
  /** Survey reply text, or the chat transcript for a live evaluation. */
  text: string;
}
export const EvaluateOut = z.object({
  finding: z.string(),
  rationale: z.string(),
  /** One line each, in order. */
  evidence: z.array(z.string()),
  recommendation: z.string(),
  risk: Risk,
});
export type EvaluateOut = z.infer<typeof EvaluateOut>;

// ---- Phase 7: play_customer (free-text mode) ----
export interface PlayCustomerInput extends ScenarioInput {
  customerName: string;
  /** Masked values only: never the full NRIC or phone number. */
  phoneMasked: string;
  nricMasked: string;
  intent: string;
  handoverSummary: string;
  journey: string;
  /** Customer replies already received for the current scripted step (the mock picks the next scripted line from it). */
  repliesSoFar: number;
  /** Recent transcript, oldest first. */
  transcript: Array<{ sender: "customer" | "agent" | "airis"; text: string }>;
  /** Live mode (e-wallet chats): the persona the model plays. Fictional values only. */
  world?: "ewallet";
  persona?: { label: string; type: string; goal: string; temperament: string; facts: string[]; brand: string; wallet: string };
  /** Live mode: the agent has not answered. The customer writes again (number of max) after waiting waitedSeconds; queued: no agent has the chat yet. */
  chase?: { number: number; of: number; waitedSeconds: number; queued: boolean };
}
export const PlayCustomerOut = z.object({ text: z.string().min(1).max(1000) });
export type PlayCustomerOut = z.infer<typeof PlayCustomerOut>;

// ---- Live mode: survey_reply (the AI customer answers Caira's survey email) ----
export interface SurveyReplyInput {
  /** The persona's id, so the Mock provider can read its surveyReply from live-ewallet.yaml. */
  personaId: string;
  world: "ewallet";
  customerName: string;
  persona: { label: string; type: string; goal: string; temperament: string; facts: string[]; brand: string; wallet: string };
  /** How the chat ended: resolved, abuse_policy, pending_technician... */
  closeReason: string;
  ticketId: string;
  /** The survey email the customer received (the body, not the subject). */
  ask: string;
  /** How the chat really went: the last messages, oldest first, personal values redacted. */
  transcript: Array<{ sender: "customer" | "agent" | "airis"; text: string }>;
}
export const SurveyReplyOut = z.object({ score: z.number().int().min(1).max(5), text: z.string().min(1).max(1000) });
export type SurveyReplyOut = z.infer<typeof SurveyReplyOut>;

// ---- Gold Cases: playbook_draft ----
export interface PlaybookDraftInput {
  /** No chat scenario applies; the mock reads the Gold Cases below. */
  scenarioId: null;
  step: 0;
  categoryId: string;
  categoryLabel: string;
  goldScenarioId: string;
  scenarioLabel: string;
  /** The approved Gold Cases to draft from. Reusable guidance only: no customer data. */
  goldCases: Array<{ id: string; sourceType: "qa_interaction" | "resolved_case" | "authored_example"; title: string; recommendedHandling: string; appliesWhen: string; exampleContent: string | null }>;
  defaults: { verifyIdentity: string; escalateWhen: string; closeWhen: string };
}
export const PlaybookDraftOut = z.object({ draft: PlaybookDraft, differences: z.array(PlaybookDifference) });
export type PlaybookDraftOut = z.infer<typeof PlaybookDraftOut>;
