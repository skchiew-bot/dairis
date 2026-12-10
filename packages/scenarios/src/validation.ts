import { z } from "zod";

/**
 * validation.yaml (docs/behavioral-intelligence.md 5.3, 5.5, 5.6 and 5.7): criterion labels and reasons, the phrase lists the
 * response validation rules read, the rewrites the rules offer, the pause override labels, the burst guard message and the
 * message optimization copy. The rules themselves live in the API (apps/api/src/airis/validation.ts and replies/optimize.ts).
 */
const CRITERIA = ["relevance", "completeness", "accuracy", "redundancy", "professionalism", "compliance", "unauthorized_commitment", "survey_solicitation", "resolution_contribution"] as const;
const OVERRIDE_REASONS = ["correction", "urgent_safety", "customer_requested", "essential_information"] as const;
const ADVICE_KINDS = ["greeting_only", "waiting_note", "fragment", "follow_up"] as const;

const titleCase = (s: string) => s.split(/\s+/).every((w) => !/^[a-z]/.test(w) || ["of", "and", "or", "to", "a", "an", "the", "in", "on", "for"].includes(w));
const Label = z.string().min(1).refine(titleCase, "labels are in Title Case");
const Sentence = z.string().min(1).refine((s) => /^[A-Z{"]/.test(s), "text starts with a capital letter");
const Phrases = z.array(z.string().min(1).refine((s) => s === s.toLowerCase(), "phrases are lower case")).min(1);

const Criterion = z.object({ label: Label, reasons: z.record(Sentence).refine((r) => !!r.flagged, "reasons.flagged is required") });

export const ValidationFile = z.object({
  rule: z.object({ id: z.string().min(1), version: z.number().int().min(1), label: Label }),
  criteria: z.object(Object.fromEntries(CRITERIA.map((c) => [c, Criterion])) as Record<(typeof CRITERIA)[number], typeof Criterion>),
  notAssessed: z.object({ noModel: Sentence, unavailable: Sentence }),
  rewrites: z.object({ professionalism: Sentence, compliance: Sentence }),
  phrases: z.object({
    surveySolicitation: Phrases,
    questionWords: Phrases,
    figureQuestions: Phrases,
    answerWords: Phrases,
    conditionWords: Phrases,
    commitmentPhrases: Phrases,
    dateWords: Phrases,
    sensitiveVerbs: Phrases,
    sensitiveItems: Phrases,
    negations: Phrases,
    abuse: Phrases,
    legal: Phrases,
    stopWords: Phrases,
    serviceWords: Phrases,
  }),
  pacing: z.object({
    overrideReasons: z.object(Object.fromEntries(OVERRIDE_REASONS.map((r) => [r, Label])) as Record<(typeof OVERRIDE_REASONS)[number], typeof Label>),
    burstSettling: Sentence.refine((s) => s.includes("{count}") && s.includes("{seconds}"), "burstSettling needs {count} and {seconds}"),
  }),
  optimization: z.object({
    followUpSec: z.number().int().min(1).max(120),
    fragmentMaxWords: z.number().int().min(1).max(20),
    advice: z.object(Object.fromEntries(ADVICE_KINDS.map((k) => [k, z.object({ title: Label, text: Sentence })])) as Record<(typeof ADVICE_KINDS)[number], z.ZodObject<{ title: typeof Label; text: typeof Sentence }>>),
    keepWriting: Sentence,
  }),
});
export type ValidationFile = z.infer<typeof ValidationFile>;

/** A scenario's `facts:` (the accuracy rule reads them). Each is a sentence the scenario YAML already states. */
export const ScenarioFacts = z.array(z.string().min(1)).default([]);
