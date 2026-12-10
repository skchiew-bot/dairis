import { z } from "zod";

/**
 * agent-activity.yaml (docs/agent-activity.md sections 3, 5 and 8): the focus tracking thresholds, the struggle rules and their copy,
 * the Recent Activity lines and the report columns. The API reads every threshold and every line from here.
 */

const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "nor", "of", "on", "or", "the", "to", "up", "vs", "with"]);

/** Title Case: every word starts with a capital, except short joining words after the first. */
export function isTitleCase(s: string): boolean {
  const words = s.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w, i) => {
    const letters = w.replace(/^[^A-Za-z]+/, "");
    if (!letters) return true;
    if (i > 0 && SMALL_WORDS.has(letters.toLowerCase().replace(/[^a-z]/g, ""))) return true;
    return /^[A-Z]/.test(letters);
  });
}

/** Sentence case: starts with a capital (or a placeholder or a figure) and is not all lower case. */
export const isSentenceCase = (s: string) => /^([A-Z]|\{|\d)/.test(s.trim());

const Title = z.string().min(1).refine(isTitleCase, (s) => ({ message: `"${s}" must be in Title Case` }));
const Sentence = z.string().min(1).refine(isSentenceCase, (s) => ({ message: `"${s}" must be in sentence case, starting with a capital` }));
/** A sentence-case template that must hold the given placeholders. */
const template = (...placeholders: string[]) =>
  Sentence.refine((t) => placeholders.every((p) => t.includes(`{${p}}`)), { message: `must contain ${placeholders.map((p) => `{${p}}`).join(", ")}` });

const SignalKind = z.enum(["time", "conversation", "quality", "workload"]);
const signal = <K extends z.infer<typeof SignalKind>>(kind: K, evidence: z.ZodTypeAny) => z.object({ kind: z.literal(kind), label: Title, evidence });
const parts = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();

/** The struggle signals, keyed by their stable code. The kind of each is fixed by the spec (section 5). */
export const StruggleSignalsConfig = z.object({
  returns_without_reply: signal("time", template("count")),
  long_inactive_focus: signal("time", template("duration")),
  long_compose: signal("time", template("duration")),
  blocked_drafts: signal("quality", template("count")),
  critical_wait: signal("conversation", template("duration")),
  negative_mood: signal("conversation", template("mood")),
  complex_case: z.object({ kind: z.literal("conversation"), label: Title, evidenceParts: parts({ inquiries: template("count"), reopened: Sentence, long: template("count") }) }),
  internal_dependency: signal("conversation", template("duration")),
  juggling: z.object({ kind: z.literal("workload"), label: Title, evidenceParts: parts({ switches: template("count", "window"), slotsFull: template("duration") }) }),
  // Rule version 2 (docs/behavioral-intelligence.md 5.8).
  excessive_focus: z.object({ kind: z.literal("time"), label: Title, evidenceParts: parts({ median: template("duration", "multiple", "reference", "category", "count"), baseline: template("duration", "category", "reference", "count") }) }),
  unresolved_questions: signal("conversation", template("count", "duration")),
  knowledge_gap: z.object({ kind: z.literal("quality"), label: Title, evidenceParts: parts({ flags: template("count"), articulated: template("count") }) }),
  rising_frustration: signal("conversation", template("from", "to")),
});
export type StruggleSignalsConfig = z.infer<typeof StruggleSignalsConfig>;
export type StruggleSignalCode = keyof StruggleSignalsConfig;

const sec = z.number().int().positive();
const perLevel = <T extends z.ZodTypeAny>(t: T) => z.object({ watch: t, help: t });

export const AgentActivityFile = z.object({
  tracking: z.object({ activeWindowSec: sec, staleAfterSec: sec, maxSignalAgeSec: sec, updateEverySec: sec }),
  struggle: z.object({
    ruleVersion: z.number().int().positive(),
    ruleLabel: Title,
    thresholds: z.object({
      returnsWithoutReply: sec,
      inactiveFocusSec: sec,
      composeSec: sec,
      blockedDrafts: sec,
      inquiries: z.number().int().min(2),
      customerMessages: sec,
      internalWaitSec: sec,
      switches: sec,
      switchWindowSec: sec,
      slotsFullWaitSec: sec,
      focusMultiple: z.number().min(1),
      focusComparables: sec,
      unresolvedQuestions: sec,
      unresolvedQuestionAgeSec: sec,
      knowledgeFlags: sec,
      articulations: sec,
      moodSteps: sec,
      moodReadings: z.number().int().min(2),
    }),
    negativeMoods: z.array(z.string().min(1)).min(1),
    /** Seconds of focus on one chat, by Gold Case category id; default for a chat with no category. */
    focusBaselines: z.record(sec).refine((b) => typeof b.default === "number", { message: "focusBaselines needs a default" }),
    /** How evidence names the category of a chat Airis cannot place in one, lower case ("general"). */
    focusDefaultLabel: z.string().regex(/^[a-z][a-z ]*$/, "focusDefaultLabel is lower case"),
    questionWords: z.array(z.string().regex(/^[a-z]+$/, "question words are lower case")).min(1),
    signals: StruggleSignalsConfig,
    causes: z.object({ complexity: Title, process_friction: Title, workload: Title, competency_gap: Title }),
    agentNudge: perLevel(Sentence),
    leadNote: perLevel(template("agent")),
    caveat: Sentence,
    assist: z.object({ why: z.object({ knowledge_gap: Sentence, unresolved_questions: Sentence, help: Sentence }).strict() }),
  }),
  monitoring: z.object({
    caveat: Sentence,
    feed: z.object({
      opened: template("person", "customer"),
      lookedIn: template("person", "customer"),
      switched: template("person", "from", "to"),
      appHidden: template("person", "duration"),
      windowBlur: template("person", "duration"),
      returned: template("person", "customer"),
      replied: template("person", "customer"),
      stale: template("person", "customer"),
      struggle: z.object({ none: template("person", "customer"), watch: template("person", "customer"), help: template("person", "customer") }),
    }),
    report: z.object({
      fileName: z.string().regex(/^[a-z0-9-]+$/, "fileName is lower case, digits and hyphens"),
      columns: z.record(Title),
      labels: z.object({
        channel: z.object({ whatsapp: Title, live_chat: Title, email: Title }),
        status: z.object({ queued: Title, open: Title, ended: Title }),
        pendingParty: z.object({ agent: Title, customer: Title, internal: Title, external: Title }),
        level: z.object({ none: Title, watch: Title, help: Title }),
      }),
    }),
  }),
});
export type AgentActivityFile = z.infer<typeof AgentActivityFile>;

/** The report's columns, in order. The API fills exactly these keys. */
export const REPORT_COLUMNS = [
  "chatId", "customerName", "channel", "agentName", "status", "pendingParty", "createdAt", "endedAt", "closeReason",
  "effortSec", "focusSec", "activeSec", "inactiveFocusSec", "composeSec", "customerWaitSec", "agentWaitSec", "internalWaitSec", "externalWaitSec", "waitingOnCustomerSec", "queueSec", "escalationSec", "multiAgentSec", "elapsedSec",
  "sessions", "sessionsWithoutResponse", "responses", "struggleLevel", "likelyCause", "signals",
] as const;

/** Problems a schema cannot see: the report columns must be exactly REPORT_COLUMNS, in order. One line per problem. (The API test checks the moods against the contract.) */
export function agentActivityIssues(file: AgentActivityFile): string[] {
  const cols = Object.keys(file.monitoring.report.columns);
  return cols.join(",") === REPORT_COLUMNS.join(",") ? [] : [`monitoring.report.columns must be, in order: ${REPORT_COLUMNS.join(", ")}`];
}

/**
 * Fills {name} placeholders. Unknown placeholders stay as they are. A value that ends with a full stop (a masked name such as "N•••• A.")
 * takes the place of the template's own full stop right after it, so a line never ends "A..".
 */
export const fillActivity = (t: string, values: Record<string, string | number>) =>
  t.replace(/\{(\w+)\}(\.?)/g, (all, k: string, dot: string) => {
    if (!(k in values)) return all;
    const v = String(values[k]);
    return dot && v.endsWith(".") ? v : v + dot;
  });
