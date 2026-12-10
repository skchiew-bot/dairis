import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import { ArticulatorFile, ScenarioArticulator, articulatorIssues } from "./articulator.js";
import { ArticulateFile, articulateIssues, scriptedAgentTexts } from "./articulate.js";
import { NextStepFile, AuditTrailFile, StepNextStep, nextStepMissing } from "./nextStep.js";
import { detectException, isGreetingOnly, nameWords, wouldMerge, type ExceptionRule, type ReplyLists } from "./replyRules.js";
import { SimNric, SimPhone } from "./simIdentity.js";
import { KbFile, LiveFile, liveIssues } from "./live.js";
import { AgentActivityFile, agentActivityIssues } from "./agentActivity.js";
import { ChannelsFile, ScenarioChannel } from "./channels.js";
import { PendingPartyFile, pendingPartyIssues } from "./pendingParty.js";
import { ScenarioFacts, ValidationFile } from "./validation.js";
import { DemoSetsFile, demoSetsIssues } from "./demoSets.js";

export * from "./replyRules.js";
export * from "./live.js";
export * from "./pricing.js";
export * from "./articulator.js";
export * from "./articulate.js";
export * from "./nextStep.js";
export * from "./agentActivity.js";
export * from "./channels.js";
export * from "./pendingParty.js";
export * from "./validation.js";
export * from "./demoSets.js";

/** Scenario content for the simulator, the seed and the tests. One source: packages/scenarios/data/*.yaml. */
export const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "data");

const Msg = z.object({ from: z.enum(["customer", "customer_token", "agent", "airis"]), text: z.string(), tag: z.string().optional() });

/** Fields for accounts and inquiries (docs/multi-inquiry.md section 2). Every one is simulated and checked here. */
export const AccountNo = z.string().regex(/^KM-\d{8}$/, "account numbers are KM- and 8 digits");
export const Email = z.string().regex(/^[^@\s]+@example\.com$/i, "simulated emails end with @example.com");
export const Passport = z.string().regex(/^[A-Z]0000\d{4}$/, "simulated passports are a letter, 0000 and 4 digits");
export { SimPhone, SimNric };

export const ChatScenario = z.object({
  id: z.string(),
  /** telco (the scripted Kirana Mobile demo, the default) or ewallet (a Live mode customer built from packages/scenarios/data/live-ewallet.yaml). */
  world: z.enum(["telco", "ewallet"]).default("telco"),
  chatId: z.string(),
  /** The channel the customer writes on (docs/agent-activity.md section 7). The simulator posts to that channel's route. */
  channel: ScenarioChannel.default("whatsapp"),
  /** scripted: the simulator plays it when the agent goes Available. on_demand: only when the presenter asks (Customer Sends an Email (Demo)). */
  arrival: z.enum(["scripted", "on_demand"]).default("scripted"),
  /** Email scenarios: the subject of the customer's first email; replies go as "Re: <subject>". Also needed when a demo set sends the scenario by email. */
  email: z.object({ subject: z.string().min(1).max(200) }).optional(),
  /**
   * Demo Control Center (docs/behavioral-intelligence.md section 7): the customer's first message (step 0 lines) when a demo set puts the
   * scenario on another channel, so an email greeting reads like an email. Without it, the step 0 lines are used on every channel.
   */
  greetingByChannel: z.object({ whatsapp: z.array(Msg).min(1), live_chat: z.array(Msg).min(1), email: z.array(Msg).min(1) }).partial().optional(),
  customer: z.object({
    fullName: z.string(),
    maskedName: z.string(),
    initials: z.string(),
    phoneMasked: z.string(),
    phoneFull: SimPhone,
    nricMasked: z.string(),
    nricFull: SimNric,
    account: z.record(z.string()),
    accountNo: AccountNo,
    email: Email,
    passportFull: Passport.optional(),
    passportMasked: z.string().optional(),
    /** How fast this customer answers: the simulator scales its reply wait by 0.5, 1 or 2. */
    replyPace: z.enum(["fast", "normal", "slow"]).default("normal"),
  }),
  /** The label of inquiry 1, such as "WiFi Drops". */
  inquiryTopic: z.string().min(1),
  /** The line the simulated customer sends for the presenter control Customer Asks About Another Account (Demo). */
  anotherAccount: z.object({ text: z.string().min(1) }).optional(),
  /** Articulator AI (docs/articulator.md section 2): the reader, the presenter draft with its canned versions, and the simulated confusion. */
  articulator: ScenarioArticulator.optional(),
  /** Agent Brief "Now" line per Gold Case scenario id this chat can be classified as. */
  briefTopics: z.record(z.string()).optional(),
  needsVerify: z.boolean(),
  arrivesAt: z.string(),
  closeLabel: z.string(),
  handoverSummary: z.string(),
  /** FR1: the open tickets and the last conversation line the Agent Brief's handover block shows (docs/reply-consolidation.md section 4). */
  handoverContext: z.object({ openTickets: z.array(z.object({ id: z.string(), title: z.string() })), lastConversation: z.string().min(1) }),
  /** Response validation's accuracy rule (docs/behavioral-intelligence.md 5.6): the verified facts of this case, taken from what this file already says. */
  facts: ScenarioFacts,
  /** The queue (team) the chat is routed to; one of the businessNumbers queues in whatsapp-cost.yaml. */
  queue: z.string().default("Kirana Care EN"),
  journey: z.object({ headline: z.string(), contacts: z.array(z.object({ date: z.string(), channel: z.string(), summary: z.string() })) }),
  caseCheck: z.object({ verdict: z.string(), tone: z.string(), explanation: z.string() }),
  surveyOnClose: z.object({ status: z.string(), tone: z.string(), explanation: z.string() }),
  steps: z.array(
    z.object({
      step: z.number(),
      trigger: z.enum(["chat_assigned", "agent_action", "airis_auto"]),
      nextAgentAction: z.string().optional(),
      agentDraft: z.string().optional(),
      /** FR5: 2 to 3 short questions this agent turn can ask in one message. */
      bundledQuestions: z.array(z.string().min(1)).min(2).max(3).optional(),
      /** No Next Step (docs/next-step-audit-trail.md section 1): what the agent's reply on this step must say, and the verified details that complete it. */
      nextStep: StepNextStep.optional(),
      messages: z.array(Msg).optional(),
      customerReplies: z.array(Msg).optional(),
      airis: z.record(z.unknown()).optional(),
      api: z.string(),
    }),
  ),
});
export type ChatScenario = z.infer<typeof ChatScenario>;

/** accounts.yaml: accounts that are not chats, the inquiry topics and the wording for added inquiries. */
export const AccountsFile = z.object({
  directory: z
    .array(
      z.object({
        id: z.string().regex(/^cus-/),
        fullName: z.string(),
        maskedName: z.string(),
        nricMasked: z.string(),
        nricFull: SimNric,
        phoneMasked: z.string(),
        phoneFull: SimPhone,
        accountName: z.string(),
        accountNo: AccountNo,
        email: Email,
        passportMasked: z.string().optional(),
        passportFull: Passport.optional(),
        address: z.string().optional(),
      }),
    )
    .min(3),
  topics: z
    .array(
      z.object({
        name: z.string().min(1),
        keywords: z.array(z.string().min(1)),
        briefNow: z.string().refine((t) => t.includes("{topic}") && t.includes("{account}"), "briefNow must contain {topic} and {account}"),
        briefNext: z.string().min(1),
        briefDone: z.string().min(1),
        articleId: z.string().optional(),
      }),
    )
    .min(1),
  verifyQuestion: z.string().refine((t) => t.includes("{account}") && t.includes("{phone}"), "verifyQuestion must contain {account} and {phone}"),
  authorisation: z.object({
    requestNote: z.string().refine((t) => t.includes("{account}") && t.includes("{phone}"), "requestNote must contain {account} and {phone}"),
    approvedNote: z.string().refine((t) => t.includes("{account}"), "approvedNote must contain {account}"),
  }),
  simulatorAnswers: z.array(z.string().regex(/^\[answer:[^\]]*\]$/i, "answers are [Answer: ...] tokens")).length(3),
});
export type AccountsFile = z.infer<typeof AccountsFile>;

export const SurveyFile = z.object({
  askTemplate: z.string(),
  surveys: z.array(
    z.object({
      id: z.string(),
      customer: z.string(),
      firstName: z.string(),
      date: z.string(),
      topic: z.string(),
      caseRef: z.string(),
      status: z.enum(["sent", "held"]),
      heldReason: z.string().optional(),
      sent: z.string().optional(),
      arrivesLate: z.boolean().optional(),
      reply: z.string().optional(),
      replied: z.string().optional(),
      score: z.number().min(1).max(5).optional(),
      sentiment: z.string().optional(),
      themes: z.string().optional(),
      effort: z.string().optional(),
      link: z.string().optional(),
      action: z.string().optional(),
      evaluation: z
        .object({ id: z.string(), finding: z.string(), why: z.string(), evidence: z.string(), conf: z.string(), route: z.string(), audit: z.string(), rec: z.string(), risk: z.enum(["low", "high"]) })
        .optional(),
    }),
  ),
});
export type SurveyFile = z.infer<typeof SurveyFile>;

export const QualityFile = z.object({
  voiceEvaluation: z.object({
    id: z.string(), customer: z.string(), agent: z.string(), ticket: z.string(), rubric: z.string(), model: z.string(), confidence: z.number(), score: z.number(), callLine: z.string(),
    transcript: z.array(z.object({ t: z.string(), who: z.string(), text: z.string() })),
    criteria: z.array(z.object({ name: z.string(), result: z.string(), why: z.string(), evidenceLines: z.array(z.number()) })),
  }),
  reviewQueue: z.array(z.object({ id: z.string(), ch: z.string(), agent: z.string(), conf: z.string(), finding: z.string(), ev: z.string(), reason: z.string(), over: z.string(), overNext: z.string(), upNext: z.string() })),
});
export type QualityFile = z.infer<typeof QualityFile>;

export const MetricsFile = z.object({ month: z.string(), headline: z.record(z.unknown()), simulated: z.record(z.unknown()) });
export type MetricsFile = z.infer<typeof MetricsFile>;

const RouteKey = z.enum(["distilled_only", "reference_model", "human_reviewer"]);
/** metrics.yaml typed: the headline results (APICTA submission) and the simulated month's figures. */
export const MetricsData = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  headline: z.object({
    source: z.string(),
    qaCoverage: z.object({ before: z.string(), after: z.string() }),
    evaluationsPerMonth: z.number(),
    qaTeam: z.object({ before: z.number(), after: z.number(), redirected: z.number() }),
  }),
  simulated: z.object({
    evaluations: z.number(),
    manualBaseline: z.object({ qaStaff: z.number(), interactionsPerMonth: z.number() }),
    exampleQaCostPerPersonRm: z.number(),
    spend: z.array(z.object({ item: z.string(), volume: z.string(), costRm: z.number() })).length(4),
    routing: z.array(z.object({ route: RouteKey, count: z.number() })),
    confidenceThreshold: z.number(),
    distillation: z.object({ casesCompared: z.number(), distilledAgreement: z.number(), referenceAgreement: z.number(), distilledCostRm: z.number(), referenceCostRm: z.number() }),
    calibration: z.object({ reviewedCases: z.number(), overrides: z.number(), coachingItems: z.number(), rubricChangesProposed: z.number(), rubricChangesApproved: z.number(), knowledgeArticlesUpdated: z.number() }),
    improvements: z.array(z.object({ fix: z.string(), from: z.string(), measure: z.string(), before: z.string(), after: z.string(), status: z.enum(["verified", "measuring"]) })),
  }),
});
export type MetricsData = z.infer<typeof MetricsData>;

/**
 * The confidences a surveys.yaml evaluation states: the distilled model's (first line) and, when it escalated, the reference model's.
 * "Distilled model: 0.64, below the 0.80 threshold / Escalated to the reference model: 0.93" gives [0.64, 0.93].
 */
export function stageConfidences(conf: string): [number, number | null] {
  const lines = conf.split("\n");
  const first = (line?: string) => {
    const m = line?.match(/:\s*(\d\.\d\d)/);
    return m ? Number(m[1]) : null;
  };
  return [first(lines[0]) ?? 0, /^Escalated to the reference model/i.test(lines[1] ?? "") ? first(lines[1]) : null];
}

// ---------- Gold Cases and Playbooks (gold-cases.yaml). Shapes match packages/contracts (Gold Case Management block). ----------

/** YAML timestamps may arrive as Date objects with some parsers; keep them as ISO strings. */
const Stamp = z.preprocess((v) => (v instanceof Date ? v.toISOString() : v), z.string());
const GoldSignal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("identity_verified") }),
  z.object({ kind: z.literal("case_opened") }),
  z.object({ kind: z.literal("customer_said"), any: z.array(z.string()).min(1) }),
  z.object({ kind: z.literal("agent_said"), any: z.array(z.string()).min(1) }),
  z.object({ kind: z.literal("agent_confirms") }),
]);
const Extras = { doneLabel: z.string().nullable().default(null), detail: z.string().nullable().default(null), articleId: z.string().nullable().default(null) };
const GoldBranch = z.object({ when: z.string(), then: z.string(), goldCaseIds: z.array(z.string()) });
const GoldStep = z.object({ id: z.string(), text: z.string(), kind: z.enum(["step", "decision"]), branches: z.array(GoldBranch), signal: GoldSignal, stpCandidate: z.boolean(), stpNote: z.string().nullable(), ...Extras });
const GoldCheck = z.object({ id: z.string(), text: z.string(), signal: GoldSignal, ...Extras });
const GoldDifference = z.object({ id: z.string(), topic: z.string(), stepId: z.string(), options: z.array(z.object({ goldCaseId: z.string(), sourceType: z.enum(["qa_interaction", "resolved_case", "authored_example"]), action: z.string() })) });
const VersionStatus = z.enum(["pending_review", "approved", "returned", "superseded", "withdrawn"]);
const Permission = z.enum(["gold_case.submit", "gold_case.review", "monitoring.view_team", "settings.manage", "demo.control"]);
const Review = { submittedBy: z.string(), submittedAt: Stamp, assignedReviewer: z.string(), decidedBy: z.string().nullable(), decidedAt: Stamp.nullable(), decisionNote: z.string().nullable() };

export const GoldFile = z.object({
  staff: z.array(z.object({ id: z.string(), name: z.string(), role: z.string(), team: z.string(), permissions: z.array(Permission) })).min(1),
  teams: z.array(z.string()).min(1),
  /** docs/behavioral-intelligence.md 5.9: an approved version's review date is its approval date plus this many days. */
  reviewAfterDays: z.number().int().positive().default(180),
  /** docs/behavioral-intelligence.md 5.9: relevance weights, adding up to 1. */
  relevance: z
    .object({ weights: z.object({ scenario: z.number().min(0).max(1), cues: z.number().min(0).max(1), category: z.number().min(0).max(1), channel: z.number().min(0).max(1) }) })
    .refine((r) => Math.abs(r.weights.scenario + r.weights.cues + r.weights.category + r.weights.channel - 1) < 1e-9, { message: "relevance weights must add up to 1" })
    .default({ weights: { scenario: 0.4, cues: 0.3, category: 0.2, channel: 0.1 } }),
  taxonomy: z.array(z.object({ id: z.string(), label: z.string(), scenarios: z.array(z.object({ id: z.string(), label: z.string(), classification: z.string(), intents: z.array(z.string()).default([]), cues: z.array(z.string()).default([]), articleId: z.string().nullable().default(null), ticketCategories: z.array(z.string()).default([]) })) })),
  historicalTickets: z.array(z.object({ id: z.string(), customerId: z.string(), category: z.string(), opened: Stamp, closed: Stamp })),
  goldCases: z.array(
    z.object({
      id: z.string(),
      sourceType: z.enum(["qa_interaction", "resolved_case", "authored_example"]),
      sourceRef: z.string().nullable(),
      versions: z.array(
        z.object({
          version: z.number().int().positive(),
          status: VersionStatus,
          categoryId: z.string(),
          scenarioId: z.string(),
          title: z.string(),
          recommendedHandling: z.string(),
          appliesWhen: z.string(),
          exampleContent: z.string().nullable(),
          exampleFileName: z.string().nullable(),
          highlights: z.array(z.string()),
          reviewerNotes: z.string().nullable(),
          teamScope: z.array(z.string()),
          ...Review,
        }),
      ),
      withdrawal: z.object({ by: z.string(), at: Stamp, reason: z.string() }).optional(),
    }),
  ),
  playbooks: z.array(
    z.object({
      id: z.string(),
      versions: z.array(
        z.object({
          version: z.number().int().positive(),
          status: VersionStatus,
          categoryId: z.string(),
          scenarioId: z.string(),
          title: z.string(),
          goldCaseIds: z.array(z.string()),
          appliesWhen: z.string(),
          verify: z.array(GoldCheck),
          steps: z.array(GoldStep),
          escalateWhen: z.string(),
          closeWhen: z.string(),
          notice: z.string().nullable().default(null),
          teamScope: z.array(z.string()),
          resolvedDifferences: z.array(GoldDifference),
          ...Review,
        }),
      ),
    }),
  ),
  playbookDrafts: z.array(
    z.object({
      goldCaseIds: z.array(z.string()),
      confidence: z.number().min(0).max(1),
      draft: z.object({ categoryId: z.string(), scenarioId: z.string(), title: z.string(), goldCaseIds: z.array(z.string()), appliesWhen: z.string(), verify: z.array(GoldCheck), steps: z.array(GoldStep), escalateWhen: z.string(), closeWhen: z.string() }),
      differences: z.array(GoldDifference),
    }),
  ),
  knowledgeArticles: z.array(z.object({ id: z.string(), title: z.string(), version: z.number().int(), approvedAt: Stamp, owner: z.string(), summary: z.string(), points: z.array(z.string()), scenarioIds: z.array(z.string()) })),
  playbookDraftDefaults: z.object({ verifyIdentity: z.string(), escalateWhen: z.string(), closeWhen: z.string() }),
});
export type GoldFile = z.infer<typeof GoldFile>;

/** Every Kept Warm message's tag starts with this, so the waiting rules can tell it from a reminder or a step message. */
export const KEPT_WARM_TAG_PREFIX = "Airis to Customer · Kept Warm";

/** reminders.yaml: wording for the reminders Airis sends when the customer goes quiet, and for the auto-close. Never names the customer. */
export const RemindersFile = z.object({
  regular: z.array(z.string().min(1)).min(2),
  final: z.string().refine((t) => t.includes("{closeIn}"), "final must contain {closeIn}"),
  closed: z.string().min(1),
  closeLabel: z.string().min(1),
  surveyHeldReason: z.string().min(1),
  tag: z.string().refine((t) => ["{number}", "{of}", "{agent}"].every((p) => t.includes(p)), "tag must contain {number}, {of} and {agent}"),
  /** Kept Warm: Airis's messages to a customer waiting for a free slot. The tag prefix is what the API's waiting rules read. */
  keepWarm: z.object({
    first: z.string().min(1),
    followUp: z.string().min(1),
    followUpAfterSeconds: z.number().int().min(10).max(3600),
    tag: z.string().refine((t) => t.startsWith(KEPT_WARM_TAG_PREFIX), `keepWarm.tag must start with "${KEPT_WARM_TAG_PREFIX}"`),
  }),
});
export type RemindersFile = z.infer<typeof RemindersFile>;

/** The wording must not name a scenario customer (full name or any part of it). Returns the offending lines. */
export function reminderNameLeaks(r: RemindersFile, chats: ChatScenario[]): string[] {
  const names = chats.flatMap((c) => [c.customer.fullName, ...c.customer.fullName.split(/\s+/)]).filter((n) => n.length > 1).map((n) => n.toLowerCase());
  const lines = [...r.regular, r.final, r.closed, r.closeLabel, r.surveyHeldReason, r.tag, r.keepWarm.first, r.keepWarm.followUp, r.keepWarm.tag];
  return lines.filter((l) => names.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(l)));
}

// ---------- WhatsApp reply consolidation (whatsapp-cost.yaml). Shapes match packages/contracts (Reply consolidation block). ----------

const Weights = z.object({ greetingOnlyOpener: z.number().min(0).max(1), waitingNoteThenAnswer: z.number().min(0).max(1), splitWithin10s: z.number().min(0).max(1), botGreetingThenMenu: z.number().min(0).max(1) });
const ExceptionKindEnum = z.enum(["link", "document", "payment", "legal", "topic_change"]);

export const WaCostFile = z.object({
  rateRm: z.number().positive(),
  freeAllowance: z.number().int().positive(),
  chargingStarts: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currency: z.string(),
  businessNumbers: z.array(z.object({ id: z.string(), name: z.string(), number: z.string().regex(/-000\d? \d{4}$/, "simulated business numbers use the 000 block"), queues: z.array(z.string()).min(1) })).min(1),
  periods: z.array(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), label: z.string(), period: z.enum(["baseline", "pilot", "live"]), pilotQueues: z.array(z.string()).optional(), mode: z.enum(["warn", "block"]).optional(), historyUntil: z.string().optional() })).min(1),
  baselineLock: z.object({ lockedAt: z.string(), lockedBy: z.string(), definition: z.string() }),
  greetingPhrases: z.array(z.string().min(1)).min(1),
  greetingFillerWords: z.array(z.string().min(1)),
  waitingNotePhrases: z.array(z.string().min(1)).min(1),
  exceptions: z.array(z.object({ kind: ExceptionKindEnum, label: z.string(), enabled: z.boolean(), patterns: z.array(z.string()) })).length(5),
  notices: z.object({
    greetingWarning: z.object({ title: z.string(), text: z.string() }),
    greetingBlocked: z.object({ title: z.string(), text: z.string() }),
    waitingNote: z.object({ title: z.string(), text: z.string() }),
    bundledQuestions: z.object({ title: z.string() }),
    held: z.object({ title: z.string() }),
    exceptionSent: z.object({ title: z.string() }),
    suggestionLabel: z.string(),
  }),
  tags: z.object({ merged: z.string(), afterHold: z.string(), exception: z.string() }),
  generator: z.object({
    seed: z.number().int(),
    conversations: z.record(z.record(z.number().int().nonnegative())),
    patterns: Weights,
    effect: z.object({ warnMode: Weights, blockMode: Weights }),
    templates: z.object({ agentGreeting: z.array(z.string()).min(1), waitingNote: z.array(z.string()).min(1), answer: z.array(z.string()).min(1), followUp: z.array(z.string()).min(1), botGreeting: z.array(z.string()).min(1), botMenu: z.array(z.string()).min(1) }),
    llm: z.object({ model: z.string(), contextAnalysisPerCustomerMessage: z.number().int().min(1), avgTokensIn: z.number().int(), avgTokensOut: z.number().int(), avgTokensCached: z.number().int(), avgFullHistoryTokens: z.number().int() }),
  }),
  bspInvoices: z.array(z.object({ month: z.string(), numberId: z.string(), invoiceNo: z.string().regex(/^ADA-SIM-/), billed: z.number().int().nonnegative().nullable(), amountRm: z.number().nonnegative().nullable(), variance: z.number().int().optional(), note: z.string().nullable() })),
  settingsDefaults: z.object({ greetingMode: z.enum(["warn", "block"]), holdSeconds: z.number().int(), waitingNoteMaxHoldSeconds: z.number().int(), debounceSeconds: z.number().int(), retentionDays: z.number().int(), devCostRm: z.number(), runningCostRmPerMonth: z.number() }),
});
export type WaCostFile = z.infer<typeof WaCostFile>;

export const replyListsOf = (w: Pick<WaCostFile, "greetingPhrases" | "greetingFillerWords" | "waitingNotePhrases">): ReplyLists => ({ greetingPhrases: w.greetingPhrases, greetingFillerWords: w.greetingFillerWords, waitingNotePhrases: w.waitingNotePhrases });

/**
 * FR7. Airis-to-customer texts (scenario steps, reminders) must not be greeting-only, and no two Airis messages that go out back to back
 * may be ones the merge rule would join (unless one carries a link, document, payment or legal text). Returns one line per offence.
 */
export function airisTextIssues(chats: ChatScenario[], reminders: RemindersFile, lists: ReplyLists, exceptions: ExceptionRule[]): string[] {
  const issues: string[] = [];
  const names = (c: ChatScenario) => nameWords(c.customer.fullName);
  for (const c of chats) {
    let carry: { text: string; where: string } | null = null;
    for (const st of c.steps) {
      const airis = (st.messages ?? []).filter((m) => m.from === "airis");
      (st.messages ?? []).forEach((m, i) => {
        const where = `${c.id} step ${st.step} message ${i + 1}`;
        if (m.from !== "airis") {
          carry = null;
          return;
        }
        if (isGreetingOnly(m.text, names(c), lists)) issues.push(`${where} is greeting-only: "${m.text}"`);
        if (carry && wouldMerge(carry.text, m.text, exceptions)) issues.push(`${where} would be merged with ${carry.where}`);
        carry = { text: m.text, where };
      });
      // A step with no customer reply leaves its last Airis message back to back with the next automatic step's first one.
      if (!airis.length) carry = null;
      else if ((st.customerReplies ?? []).length) carry = null;
    }
  }
  for (const [k, t] of Object.entries({ final: reminders.final, closed: reminders.closed, "keepWarm.first": reminders.keepWarm.first, "keepWarm.followUp": reminders.keepWarm.followUp, ...Object.fromEntries(reminders.regular.map((r, i) => [`regular ${i + 1}`, r])) }))
    if (isGreetingOnly(t, [], lists)) issues.push(`reminders.yaml ${k} is greeting-only: "${t}"`);
  return issues;
}

const WA_COST_STAFF_TEXT = "whatsapp-cost.yaml";

const read = (f: string) => parse(readFileSync(join(DATA_DIR, f), "utf8"));

export function loadScenarios() {
  const chats = readdirSync(DATA_DIR)
    .filter((f) => f.startsWith("chat-") && f.endsWith(".yaml"))
    .sort()
    .map((f) => ChatScenario.parse(read(f)))
    .sort((a, b) => a.chatId.localeCompare(b.chatId));
  for (const c of chats) if (c.channel === "email" && !c.email) throw new Error(`${c.id}: an email scenario needs email.subject`);
  // The API counts a step's expected replies from the scenario as written, so a channel greeting keeps step 0's number of lines.
  for (const c of chats)
    for (const [ch, lines] of Object.entries(c.greetingByChannel ?? {}))
      if (lines && lines.length !== (c.steps[0]?.customerReplies ?? []).length) throw new Error(`${c.id}: greetingByChannel.${ch} must have as many lines as step 0`);
  const reminders = RemindersFile.parse(read("reminders.yaml"));
  const leaks = reminderNameLeaks(reminders, chats);
  if (leaks.length) throw new Error(`reminders.yaml must not name a customer: ${leaks.join(" | ")}`);
  const waCost = WaCostFile.parse(read("whatsapp-cost.yaml"));
  const queues = new Set(waCost.businessNumbers.flatMap((n) => n.queues));
  for (const c of chats) if (!queues.has(c.queue)) throw new Error(`${c.id}: queue "${c.queue}" is not a business number queue in ${WA_COST_STAFF_TEXT}`);
  for (const p of waCost.periods) for (const q of p.pilotQueues ?? []) if (!queues.has(q)) throw new Error(`${WA_COST_STAFF_TEXT}: pilot queue "${q}" is unknown`);
  for (const q of Object.values(waCost.generator.conversations).flatMap((m) => Object.keys(m))) if (!queues.has(q)) throw new Error(`${WA_COST_STAFF_TEXT}: generator queue "${q}" is unknown`);
  const accounts = AccountsFile.parse(read("accounts.yaml"));
  const articulator = ArticulatorFile.parse(read("articulator.yaml"));
  const artIssues = articulatorIssues(chats, articulator);
  for (const c of chats) for (const st of c.steps) {
    const e = (st.airis as { emotion?: string } | undefined)?.emotion;
    if (e && !articulator.moodAdvice[e]) artIssues.push(`${c.id}: emotion ${e} has no moodAdvice line`);
  }
  if (artIssues.length) throw new Error(`articulator: ${artIssues.join(" | ")}`);
  const nextStep = NextStepFile.parse(read("next-step.yaml"));
  const auditTrail = AuditTrailFile.parse(read("audit-trail.yaml"));
  const nsIssues = nextStepIssues(chats);
  if (nsIssues.length) throw new Error(`next-step: ${nsIssues.join(" | ")}`);
  const gold = GoldFile.parse(read("gold-cases.yaml"));
  const known = new Set(gold.knowledgeArticles.map((k) => k.id));
  for (const t of accounts.topics) if (t.articleId && !known.has(t.articleId)) throw new Error(`accounts.yaml: topic "${t.name}" cites unknown article ${t.articleId}`);
  const all = [...chats.map((c) => c.customer), ...accounts.directory];
  for (const key of ["accountNo", "phoneFull", "email"] as const) {
    const values = all.map((a) => a[key].toLowerCase());
    if (new Set(values).size !== values.length) throw new Error(`Two accounts share the same ${key} (chat scenarios and accounts.yaml)`);
  }
  const issues = airisTextIssues(chats, reminders, replyListsOf(waCost), waCost.exceptions);
  if (issues.length) throw new Error(`Airis texts break the reply rules (FR7): ${issues.join(" | ")}`);
  const live = LiveFile.parse(read("live-ewallet.yaml"));
  const kb = KbFile.parse(read("kb-sutera-pay.yaml"));
  const liveProblems = liveIssues(live, kb);
  if (liveProblems.length) throw new Error(`Live mode data: ${liveProblems.join(" | ")}`);
  const articulate = ArticulateFile.parse(read("articulate.yaml"));
  const articulateProblems = articulateIssues(articulate, articulator, [...scriptedAgentTexts(chats), ...kb.articles.map((a) => ({ where: `kb ${a.id} agentAnswer`, text: a.agentAnswer }))]);
  if (articulateProblems.length) throw new Error(`articulate.yaml: ${articulateProblems.join(" | ")}`);
  const demo = DemoSetsFile.parse(read("demo-sets.yaml"));
  const demoProblems = demoSetsIssues(demo, chats);
  if (demoProblems.length) throw new Error(`demo-sets.yaml: ${demoProblems.join(" | ")}`);
  const agentActivity = AgentActivityFile.parse(read("agent-activity.yaml"));
  const activityProblems = agentActivityIssues(agentActivity);
  const categoryIds = new Set(["default", ...gold.taxonomy.map((c) => c.id)]);
  for (const k of Object.keys(agentActivity.struggle.focusBaselines)) if (!categoryIds.has(k)) activityProblems.push(`struggle.focusBaselines.${k} is not a Gold Case category`);
  if (activityProblems.length) throw new Error(`agent-activity.yaml: ${activityProblems.join(" | ")}`);
  const pendingParty = PendingPartyFile.parse(read("pending-party.yaml"));
  const pendingProblems = pendingPartyIssues(pendingParty);
  if (pendingProblems.length) throw new Error(`pending-party.yaml: ${pendingProblems.join(" | ")}`);
  return {
    chats,
    live,
    kb,
    reminders,
    waCost,
    surveys: SurveyFile.parse(read("surveys.yaml")),
    quality: QualityFile.parse(read("quality.yaml")),
    metrics: MetricsFile.parse(read("metrics.yaml")),
    metricsData: MetricsData.parse(read("metrics.yaml")),
    gold,
    accounts,
    articulator,
    articulate,
    nextStep,
    auditTrail,
    agentActivity,
    channels: ChannelsFile.parse(read("channels.yaml")),
    pendingParty,
    validation: ValidationFile.parse(read("validation.yaml")),
    demo,
  };
}

/** True for the scripted Pulse Check step: step 1, with an Airis message tagged Pulse Check ("Are you still there?"). */
export const isPulseCheckStep = (sc: Pick<ChatScenario, "steps">, idx: number) => idx === 1 && (sc.steps[1]?.messages ?? []).some((m) => /Pulse Check/i.test(m.tag ?? ""));

/**
 * A scenario as a demo set plays it: on the set's channel, under this run's chat id, with the greeting for that channel
 * (greetingByChannel) as its step 0 lines. On a channel without Pulse Check (the API's channelRules says so; Email), the customer has
 * no "Yes, still here." to give, so the Pulse Check step's lines are dropped. Everything else is the scenario as written.
 */
export function playedScenario(sc: ChatScenario, channel: ScenarioChannel, chatId: string, opts: { pulseCheck: boolean } = { pulseCheck: true }): ChatScenario {
  const greeting = sc.greetingByChannel?.[channel];
  const steps = sc.steps.map((st, i) => {
    if (i === 0 && greeting) return { ...st, customerReplies: greeting };
    if (!opts.pulseCheck && isPulseCheckStep(sc, i)) return { ...st, customerReplies: [] };
    return st;
  });
  return { ...sc, channel, chatId, steps };
}

/**
 * No Next Step. For a step with `nextStep`: the scripted agentDraft must be demoDraft + a space + verified.insert, and it, the Articulator
 * draft and versions and the Explain Simply text must all pass the rule (no invented delivery date or time either way). One line per offence.
 */
export function nextStepIssues(chats: ChatScenario[]): string[] {
  const out: string[] = [];
  for (const c of chats) {
    for (const st of c.steps) {
      const ns = st.nextStep;
      if (!ns) continue;
      const where = `${c.id} step ${st.step}`;
      if (st.agentDraft !== `${ns.demoDraft} ${ns.verified.insert}`) out.push(`${where}: agentDraft must equal nextStep.demoDraft + " " + nextStep.verified.insert`);
      if (!nextStepMissing(ns.demoDraft, ns)) out.push(`${where}: nextStep.demoDraft must be missing the next step`);
      const passing: Array<[string, string | undefined]> = [
        ["agentDraft", st.agentDraft],
        ["articulator.demoDraft", c.articulator?.demoDraft],
        ...Object.entries(c.articulator?.versions ?? {}).map(([k, v]): [string, string | undefined] => [`articulator.versions.${k}`, v]),
        ["articulator.confusion.explain", c.articulator?.confusion?.explain],
      ];
      for (const [name, text] of passing) if (text && nextStepMissing(text, ns)) out.push(`${where}: ${name} does not pass the Next Step rule`);
    }
  }
  return out;
}
