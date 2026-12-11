import { asc, eq, like, not, sql } from "drizzle-orm";
import { HISTORICAL_REVIEW_PREFIX, schema } from "@dairis/db";
import { CalibrationSummary, LiveReviewQueue, ReviewQueue, ReviewQueueItem, type ReviewSubmission, type World } from "@dairis/contracts";
import type { z } from "zod";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { evaluationView, mustEvaluation, reviewOf, worldOfEvaluation } from "./evaluations.js";
import { fmt, round } from "./format.js";
import { liveMonth, measuredBasis, monthOf } from "./live.js";

type EvalRow = typeof schema.evaluations.$inferSelect;
type FollowKind = "coaching" | "rubric_proposal" | "calibration_case" | "knowledge_update";

/** The world of a review: its evaluation's. */
const worldOfReview = (ctx: AppContext, evaluationId: string): World => {
  const row = ctx.db.select({ surveyId: schema.evaluations.surveyId, chatId: schema.evaluations.chatId }).from(schema.evaluations).where(eq(schema.evaluations.id, evaluationId)).get();
  return row ? worldOfEvaluation(ctx, row) : "telco";
};
/** Reviews made through the API in one world; the seeded ones (RV-H-...) are already in the metrics.yaml baseline. */
const liveReviews = (ctx: AppContext, world: World = "telco") => ctx.db.select().from(schema.reviews).where(not(like(schema.reviews.id, `${HISTORICAL_REVIEW_PREFIX}%`))).all().filter((r) => worldOfReview(ctx, r.evaluationId) === world);
const queueEntry = (ctx: AppContext, id: string) => ctx.scenarios.quality.reviewQueue.find((q) => q.id === id);

/** Which follow-up an override creates, from the scenario's next-step text. */
export function overrideKind(overNext: string): FollowKind {
  if (/^Rubric change proposed/i.test(overNext)) return "rubric_proposal";
  if (/^Approved knowledge updated/i.test(overNext)) return "knowledge_update";
  return "calibration_case";
}

const GENERIC = {
  reason: "Finding not supported",
  explanation: "Reviewer judged that the evidence does not support the finding.",
  overNext: "Logged as a disagreement to recalibrate scoring.",
  upNext: (agent: string | null) => `Coaching item created for ${agent ?? "the agent"}: review the finding with the agent.`,
};

function followUpView(ctx: AppContext, row: EvalRow, reviewId: string) {
  const f = ctx.db.select().from(schema.reviewFollowups).where(eq(schema.reviewFollowups.reviewId, reviewId)).get();
  if (!f) return null;
  const base = { id: f.id, text: f.text, createdAt: f.at };
  if (f.kind === "coaching") return { kind: "coaching_item" as const, ...base, agentName: row.agentName ?? "Agent" };
  if (f.kind === "rubric_proposal") return { kind: "rubric_proposal" as const, ...base, rubric: f.text.match(/QA-[A-Za-z]+ v\d+(?:\.\d+)*/)?.[0] ?? row.rubricVersion };
  if (f.kind === "knowledge_update") return { kind: "knowledge_update" as const, ...base };
  return { kind: "calibration_case" as const, ...base };
}

function queueItem(ctx: AppContext, row: EvalRow): z.infer<typeof ReviewQueueItem> {
  const q = queueEntry(ctx, row.id);
  const review = reviewOf(ctx, row.id);
  const over = q?.over ?? GENERIC.explanation;
  const result = review
    ? {
        review: { id: review.id, evaluationId: review.evaluationId, reviewer: review.reviewer, outcome: review.outcome, reason: review.reason, rubricChange: review.rubricChange, knowledgeChange: review.knowledgeChange, at: review.at },
        outcomeText: review.outcome === "upheld" ? "Upheld." : `Overridden: ${review.reason ?? over}`,
        nextText: review.outcome === "upheld" ? (q?.upNext ?? GENERIC.upNext(row.agentName)) : (q?.overNext ?? GENERIC.overNext),
        followUp: followUpView(ctx, row, review.id),
      }
    : null;
  return ReviewQueueItem.parse({
    id: row.id,
    channel: row.channel,
    agentName: row.agentName ?? "Agent",
    referenceConfidence: row.confidence,
    finding: row.finding,
    evidence: row.evidence,
    status: review ? review.outcome : "pending",
    suggestedOverride: { reason: q?.reason ?? GENERIC.reason, explanation: over },
    result,
  });
}

/** The Calibration tab: the metrics.yaml baseline plus the reviews made through the API. */
export function calibrationSummary(ctx: AppContext): z.infer<typeof CalibrationSummary> {
  const base = ctx.scenarios.metricsData.simulated.calibration;
  const live = liveReviews(ctx);
  const follow = ctx.db.select().from(schema.reviewFollowups).all().filter((f) => live.some((r) => r.id === f.reviewId));
  const count = (k: FollowKind) => follow.filter((f) => f.kind === k).length;
  const reviewedCases = base.reviewedCases + live.length;
  const overrides = base.overrides + live.filter((r) => r.outcome === "overridden").length;
  const coachingItems = base.coachingItems + count("coaching");
  const rubricChangesProposed = base.rubricChangesProposed + count("rubric_proposal");
  const knowledgeArticlesUpdated = base.knowledgeArticlesUpdated + count("knowledge_update");
  const agreement = round((reviewedCases - overrides) / reviewedCases, 3);
  const pending = pendingReviews(ctx).length;
  const fixes = ctx.scenarios.metricsData.simulated.improvements.length;
  return CalibrationSummary.parse({
    month: ctx.scenarios.metricsData.month,
    reviewedCases,
    overrides,
    coachingItems,
    rubricChangesProposed,
    rubricChangesApproved: base.rubricChangesApproved,
    knowledgeArticlesUpdated,
    reviewerAgreement: agreement,
    pendingReviews: pending,
    tiles: [
      { key: "reviewed_cases", label: "Human-Reviewed Cases", value: fmt(reviewedCases), note: "This month, from the escalation route" },
      { key: "reviewer_agreement", label: "Reviewer Agreement", value: `${(agreement * 100).toFixed(1)}%`, note: "Distilled model against human outcome" },
      { key: "overrides", label: "Overrides", value: fmt(overrides), note: "Each one becomes a calibration case" },
      { key: "coaching_items", label: "Coaching Items Created", value: fmt(coachingItems), note: "Sent to team leaders with the evidence" },
    ],
    changes: [
      { key: "rubric", label: "Rubric", text: `${rubricChangesProposed} changes proposed, ${base.rubricChangesApproved} approved into QA-Digital v3.2.`, tone: "purple" },
      { key: "knowledge", label: "Approved knowledge", text: `${knowledgeArticlesUpdated} articles updated from overridden findings.`, tone: "purple" },
      { key: "coaching", label: "Coaching", text: `${coachingItems} coaching items; the most common is confirming the fix before closing.`, tone: "green" },
      { key: "service_processes", label: "Service processes", text: `${fixes} fixes raised from recurring findings, tracked on the Coverage and ROI tab.`, tone: "amber" },
    ],
  });
}

/** Each world has its own review queue: a Live evaluation never joins the Simulator's, and the other way round. */
const humanRows = (ctx: AppContext, world: World = "telco") => ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.route, "human_reviewer")).orderBy(asc(sql`rowid`)).all().filter((r) => worldOfEvaluation(ctx, r) === world);
const pendingReviews = (ctx: AppContext, world: World = "telco") => humanRows(ctx, world).filter((r) => !reviewOf(ctx, r.id));

/** The Calibration tab in Live: counted from Live reviews of the month only, with no metrics.yaml baseline. */
export function liveCalibrationSummary(ctx: AppContext, month?: string): z.infer<typeof CalibrationSummary> {
  const m = liveMonth(month);
  const live = liveReviews(ctx, "ewallet").filter((r) => monthOf(r.at) === m);
  const follow = ctx.db.select().from(schema.reviewFollowups).all().filter((f) => live.some((r) => r.id === f.reviewId));
  const count = (k: FollowKind) => follow.filter((f) => f.kind === k).length;
  const reviewedCases = live.length;
  const overrides = live.filter((r) => r.outcome === "overridden").length;
  const coachingItems = count("coaching");
  const rubricChangesProposed = count("rubric_proposal");
  const knowledgeArticlesUpdated = count("knowledge_update");
  const agreement = reviewedCases ? round((reviewedCases - overrides) / reviewedCases, 3) : 0;
  return CalibrationSummary.parse({
    month: m,
    reviewedCases,
    overrides,
    coachingItems,
    rubricChangesProposed,
    rubricChangesApproved: 0,
    knowledgeArticlesUpdated,
    reviewerAgreement: agreement,
    pendingReviews: pendingReviews(ctx, "ewallet").length,
    tiles: [
      { key: "reviewed_cases", label: "Human-Reviewed Cases", value: fmt(reviewedCases), note: "Live evaluations reviewed this month" },
      { key: "reviewer_agreement", label: "Reviewer Agreement", value: reviewedCases ? `${(agreement * 100).toFixed(1)}%` : "—", note: reviewedCases ? "Findings upheld out of all reviewed" : "No Live review yet" },
      { key: "overrides", label: "Overrides", value: fmt(overrides), note: "Each one becomes a calibration case" },
      { key: "coaching_items", label: "Coaching Items Created", value: fmt(coachingItems), note: "From upheld Live findings" },
    ],
    changes: [
      { key: "rubric", label: "Rubric", text: `${rubricChangesProposed} changes proposed from Live reviews.`, tone: "purple" },
      { key: "knowledge", label: "Approved knowledge", text: `${knowledgeArticlesUpdated} updates proposed from overridden Live findings.`, tone: "purple" },
      { key: "coaching", label: "Coaching", text: `${coachingItems} coaching items from upheld Live findings.`, tone: "green" },
    ],
  });
}

/** GET /v1/reviews?status=. Historical reviews (before the demo) are not cards; they sit in the baseline counts. */
export function reviewQueue(ctx: AppContext, status: "pending" | "completed" | "all", world: World = "telco"): z.infer<typeof ReviewQueue> | z.infer<typeof LiveReviewQueue> {
  const rows = humanRows(ctx, world).filter((r) => {
    const rv = reviewOf(ctx, r.id);
    if (rv?.id.startsWith(HISTORICAL_REVIEW_PREFIX)) return false;
    return status === "all" || (status === "pending" ? !rv : !!rv);
  });
  if (world === "ewallet") {
    const calibration = liveCalibrationSummary(ctx);
    const none = humanRows(ctx, world).length === 0;
    return LiveReviewQueue.parse({ pendingCount: pendingReviews(ctx, world).length, reviews: rows.map((r) => queueItem(ctx, r)), calibration, measured: measuredBasis(calibration.month, none ? "No Live evaluation has been sent to a human reviewer yet." : null) });
  }
  return ReviewQueue.parse({ pendingCount: pendingReviews(ctx).length, reviews: rows.map((r) => queueItem(ctx, r)), calibration: calibrationSummary(ctx) });
}

/** POST /v1/reviews/{id}: uphold or override. Writes reviews, review_followups and audit; returns the updated counts. */
export function submitReview(ctx: AppContext, evaluationId: string, body: ReviewSubmission, reviewer: string, world: World = "telco") {
  const row = mustEvaluation(ctx, evaluationId);
  // An evaluation of the other world is 404, as on GET /v1/evaluations/{id}.
  if (worldOfEvaluation(ctx, row) !== world) throw new HttpError(404, `Evaluation ${evaluationId} not found`);
  if (row.route !== "human_reviewer") throw new HttpError(409, `Evaluation ${evaluationId} was not sent to a human reviewer`);
  if (reviewOf(ctx, evaluationId)) throw new HttpError(409, `Evaluation ${evaluationId} has already been reviewed`);
  const q = queueEntry(ctx, evaluationId);
  const now = new Date().toISOString();
  const reviewId = `rev-${evaluationId}`;
  const upheld = body.outcome === "upheld";
  // The web may send the button label as the reason; the stored reason is then the full explanation.
  const given = (body.reason ?? "").trim();
  const reason = upheld ? (given || null) : given === q?.reason || given === "" ? (q?.over ?? GENERIC.explanation) : given;

  const text = upheld ? (q?.upNext ?? GENERIC.upNext(row.agentName)) : (q?.overNext ?? GENERIC.overNext);
  const kind: FollowKind = upheld ? "coaching" : overrideKind(text);
  const rubricChange = kind === "rubric_proposal" ? (text.match(/QA-[A-Za-z]+ v\d+(?:\.\d+)*/)?.[0] ?? text) : null;
  const knowledgeChange = kind === "knowledge_update" ? text.replace(/^Approved knowledge updated:\s*/i, "") : null;

  ctx.db.insert(schema.reviews).values({ id: reviewId, evaluationId, reviewer, outcome: body.outcome, reason, rubricChange, knowledgeChange, at: now }).run();
  const followUpId = `fu-${evaluationId}`;
  ctx.db.insert(schema.reviewFollowups).values({ id: followUpId, evaluationId, reviewId, kind, text, at: now }).run();

  const auditId = writeAudit(ctx.db, { actor: reviewer, action: upheld ? "review.upheld" : "review.overridden", target: evaluationId, payload: { evaluationId, reviewId, outcome: body.outcome, ...(reason ? { reason } : {}), ...(world === "ewallet" ? { world } : {}) } });
  const followAction = { coaching: "coaching.created", rubric_proposal: "rubric.change_proposed", calibration_case: "calibration.case_logged", knowledge_update: "knowledge.update_proposed" }[kind];
  writeAudit(ctx.db, { actor: reviewer, action: followAction, target: evaluationId, payload: { evaluationId, reviewId, followUpId, agent: row.agentName, text } });
  ctx.bus.publish({ type: "review.completed", reviewId: evaluationId, outcome: body.outcome });

  const item = queueItem(ctx, row);
  return { ...item.result!, item, calibration: world === "ewallet" ? liveCalibrationSummary(ctx) : calibrationSummary(ctx), pendingCount: pendingReviews(ctx, world).length, auditId };
}
