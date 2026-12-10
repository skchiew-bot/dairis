import { asc, desc, eq, like, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { ApprovalState, Evaluation, EvaluationDetail, type EvaluationStage, type StartEvaluation, type VoiceEvaluation, type World } from "@dairis/contracts";
import type { z } from "zod";
import { EvaluateOut } from "../ai/types.js";
import { stateOf } from "../airis/state.js";
import { writeAudit } from "../audit/index.js";
import { displayName, liveChatOfSurvey } from "../caira/index.js";
import { HttpError, type AppContext } from "../context.js";
import { worldOfChatId, worldOfSurvey } from "../live/world.js";
import { fmt, round, serialQueue, titleCase } from "./format.js";
import { readDemoRun } from "../demo/run.js";

type EvalRow = typeof schema.evaluations.$inferSelect;
type Route = EvalRow["route"];

export const DISTILLED_VERSION = "airis-distilled v1.4";
export const REFERENCE_VERSION = "airis-reference v2.1";
export const ROUTE_LABEL: Record<Route, string> = { distilled_only: "No Escalation", reference_model: "Escalated to Reference Model", human_reviewer: "Escalated to Human Reviewer" };

/** The world an evaluation belongs to: its survey's customer, or its chat. Everything else (the simulated month, post-call voice) is the Simulator's. */
export function worldOfEvaluation(ctx: AppContext, row: { surveyId: string | null; chatId: string | null }): World {
  if (row.surveyId) {
    const survey = ctx.db.select({ customerId: schema.surveys.customerId }).from(schema.surveys).where(eq(schema.surveys.id, row.surveyId)).get();
    return survey ? worldOfSurvey(survey) : "telco";
  }
  return row.chatId ? worldOfChatId(ctx.db, row.chatId) : "telco";
}

/** An evaluation made through the API gets ids from EV-89001; ids below that are the seeded start state and the simulated month. */
export const isLiveEvaluation = (id: string) => /^EV-89\d+$/.test(id);

/** A survey reply starts an evaluation at a score of 3 or below, or when it says the issue is unresolved. */
export const NOT_TRIGGERED_NOTE = "Airis starts an evaluation when the score is 3 or below, or the reply says the issue is unresolved.";
export const TRIGGERED_NOTE = "Score of 3 or below, or the reply says the issue is unresolved.";
export const shouldEvaluate = (score: number, text: string) => score <= 3 || /\b(not (been )?(fixed|resolved|solved)|unresolved|still (not|dropping|broken|waiting|happening|isn[’']t|is not))\b/i.test(text);

const usageRows = (ctx: AppContext, evaluationId: string) => ctx.db.select().from(schema.aiUsage).where(eq(schema.aiUsage.evaluationId, evaluationId)).orderBy(asc(sql`rowid`)).all();
export const reviewOf = (ctx: AppContext, evaluationId: string) => ctx.db.select().from(schema.reviews).where(eq(schema.reviews.evaluationId, evaluationId)).get();

const numberText = (n: number) => fmt(n);

/** Distilled and reference stage confidences as stored; falls back to the evaluation's own confidence. */
function storedStages(row: EvalRow): Array<{ stage: "distilled" | "reference"; model: string | null; confidence: number | null }> {
  try {
    const parsed = JSON.parse(row.stages ?? "null");
    if (Array.isArray(parsed) && parsed.length === 2) return parsed;
  } catch {
    // fall through to the default
  }
  const [d, r] = row.modelVersion.split(", then ");
  return [
    { stage: "distilled", model: d ?? DISTILLED_VERSION, confidence: row.route === "distilled_only" ? row.confidence : null },
    { stage: "reference", model: r ?? null, confidence: row.route === "distilled_only" ? null : row.confidence },
  ];
}

function buildStages(row: EvalRow, threshold: number, review: ReturnType<typeof reviewOf>): EvaluationStage[] {
  const [d, r] = storedStages(row);
  const dConf = d.confidence;
  const reached = row.route !== "distilled_only";
  const human: EvaluationStage = {
    stage: "human",
    model: null,
    confidence: null,
    threshold,
    outcome: row.route !== "human_reviewer" ? "not_reached" : review ? review.outcome : "pending",
  };
  return [
    { stage: "distilled", model: d.model, confidence: dConf, threshold, outcome: reached ? "below_threshold" : "accepted" },
    { stage: "reference", model: reached ? r.model : null, confidence: reached ? r.confidence : null, threshold, outcome: !reached ? "not_reached" : row.route === "reference_model" ? "accepted" : "below_threshold" },
    human,
  ];
}

function confidenceLines(row: EvalRow, stages: EvaluationStage[], threshold: number, review: ReturnType<typeof reviewOf>): string[] {
  const t = threshold.toFixed(2);
  const [d, r] = stages;
  if (row.route === "distilled_only") return [`Distilled model: ${d.confidence?.toFixed(2)}, at or above the ${t} threshold`, "No escalation needed"];
  const refLine = `Escalated to the reference model: ${r.confidence?.toFixed(2)}`;
  if (row.route === "reference_model") return [`Distilled model: ${d.confidence?.toFixed(2)}, below the ${t} threshold`, refLine, "Human reviewer: not required"];
  const humanLine = review ? (review.outcome === "upheld" ? "Sent to a human reviewer: finding confirmed by QA, used for calibration" : "Sent to a human reviewer: finding overridden by QA, used for calibration") : "Sent to a human reviewer: waiting for review";
  return [`Distilled model: ${d.confidence?.toFixed(2)}, below the ${t} threshold`, `${refLine}, still below threshold`, humanLine];
}

function auditLines(row: EvalRow, review: ReturnType<typeof reviewOf>, usage: ReturnType<typeof usageRows>): string[] {
  const models = row.modelVersion.split(", then ");
  const lines = [`Rubric: ${row.rubricVersion}`, `${models.length > 1 ? "Models" : "Model"}: ${row.modelVersion}`];
  if (review) lines.push(`Reviewer outcome: ${review.outcome}, ${review.reviewer}`);
  if (usage.length) {
    const tin = usage.reduce((a, u) => a + u.tokensIn, 0);
    const tout = usage.reduce((a, u) => a + u.tokensOut, 0);
    const min = usage.reduce((a, u) => a + u.transcriptionMin, 0);
    const cost = usage.reduce((a, u) => a + u.costRm, 0);
    lines.push(`Tokens: ${numberText(tin)} in · ${numberText(tout)} out${min > 0 ? ` · Transcription ${Math.round(min)} min` : ""} · Cost RM ${cost.toFixed(2)}`);
  }
  return lines;
}

function approvalOf(ctx: AppContext, row: EvalRow, reviewStatus: "not_required" | "pending" | "upheld" | "overridden"): z.infer<typeof ApprovalState> {
  const required = row.risk === "high";
  const approved = !!row.approvedBy;
  const blocked = required && !approved;
  const approvalAudit = approved
    ? ctx.db.select({ id: schema.auditEvents.id, action: schema.auditEvents.action }).from(schema.auditEvents).where(eq(schema.auditEvents.target, row.id)).orderBy(desc(sql`rowid`)).all().find((a) => a.action === "evaluation.recommendation_approved")?.id ?? null
    : null;
  return ApprovalState.parse({
    required,
    status: !required ? "not_required" : approved ? "approved" : "pending",
    blocked,
    canApprove: blocked && reviewStatus !== "pending",
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    auditId: approvalAudit,
    label: !required ? "Low Risk · No Approval Needed" : approved ? `Approved by ${titleCase(row.approvedBy!)} · Logged` : "High Risk · Needs Human Approval",
    tone: !required ? "neutral" : approved ? "positive" : "negative",
  });
}

/** One evaluation as the Survey and Quality screens show it. Everything is read from the database; scripted text only for the voice call. */
export function evaluationView(ctx: AppContext, row: EvalRow): z.infer<typeof Evaluation> {
  const db = ctx.db;
  const survey = row.surveyId ? db.select().from(schema.surveys).where(eq(schema.surveys.id, row.surveyId)).get() : undefined;
  const chat = row.chatId ? db.select().from(schema.chats).where(eq(schema.chats.id, row.chatId)).get() : undefined;
  const voice = ctx.scenarios.quality.voiceEvaluation;
  const ticketId = survey?.ticketId ?? (chat ? (stateOf(chat).close?.ticketId ?? null) : null) ?? (row.id === voice.id ? voice.ticket : null);
  const customerId = survey?.customerId ?? chat?.customerId;
  const customer = customerId ? db.select().from(schema.customers).where(eq(schema.customers.id, customerId)).get() : undefined;
  const review = reviewOf(ctx, row.id);
  const reviewStatus = row.route !== "human_reviewer" ? "not_required" : (review?.outcome ?? "pending");
  const threshold = ctx.ai.threshold;
  const stages = buildStages(row, threshold, review);
  const usage = usageRows(ctx, row.id);
  const scripted = ctx.scenarios.surveys.surveys.find((v) => v.evaluation?.id === row.id)?.evaluation;
  // The wording for the surveys in surveys.yaml is theirs; evaluations made live are worded from their own stages and usage.
  const confLines = scripted ? scripted.conf.split("\n") : confidenceLines(row, stages, threshold, review);
  const auditL = scripted ? scripted.audit.split("\n") : auditLines(row, review, usage);
  const tin = usage.reduce((a, u) => a + u.tokensIn, 0);
  const tout = usage.reduce((a, u) => a + u.tokensOut, 0);
  return Evaluation.parse({
    id: row.id,
    source: row.source,
    surveyId: row.surveyId,
    ticketId,
    chatId: row.chatId,
    customerName: customer ? displayName(ctx, ticketId, customer) : null,
    agentName: row.agentName,
    channel: row.channel,
    finding: row.finding,
    rationale: row.rationale,
    evidenceLines: row.evidence.split("\n").filter((l) => l.trim() !== ""),
    rubricVersion: row.rubricVersion,
    modelVersion: row.modelVersion,
    modelVersions: row.modelVersion.split(", then "),
    confidence: row.confidence,
    threshold,
    stages,
    route: row.route,
    routeLabel: ROUTE_LABEL[row.route],
    confidenceLines: confLines,
    auditLines: auditL,
    recommendation: row.recommendation,
    risk: row.risk,
    approval: approvalOf(ctx, row, reviewStatus),
    reviewStatus,
    review: review ? { id: review.id, evaluationId: review.evaluationId, reviewer: review.reviewer, outcome: review.outcome, reason: review.reason, rubricChange: review.rubricChange, knowledgeChange: review.knowledgeChange, at: review.at } : null,
    aiUsage: {
      tokensIn: tin,
      tokensOut: tout,
      transcriptionMin: usage.reduce((a, u) => a + u.transcriptionMin, 0),
      costRm: round(usage.reduce((a, u) => a + u.costRm, 0), 6),
      calls: usage.map((u) => ({ id: u.id, task: u.task, provider: u.provider, model: u.model, tokensIn: u.tokensIn, tokensOut: u.tokensOut, transcriptionMin: u.transcriptionMin, costRm: u.costRm, at: u.at })),
    },
    createdAt: row.createdAt,
  });
}

/** The post-call voice view (EV-88067): transcript, criteria and score come from quality.yaml. Null for every other evaluation. */
export function voiceView(ctx: AppContext, row: EvalRow): z.infer<typeof VoiceEvaluation> | null {
  const v = ctx.scenarios.quality.voiceEvaluation;
  if (row.id !== v.id) return null;
  return {
    customerName: v.customer,
    agentName: v.agent,
    ticketId: v.ticket,
    callLine: v.callLine,
    summaryLine: `Rubric ${v.rubric} · ${v.model} · Confidence ${v.confidence.toFixed(2)}, no escalation`,
    score: v.score,
    maxScore: 100,
    transcript: v.transcript.map((l, i) => ({ id: `L${i}`, t: l.t, who: l.who === "Agent" ? "Agent" : "Customer", text: l.text })),
    criteria: v.criteria.map((c, i) => ({ id: `K${i}`, name: c.name, result: c.result === "Met" ? "Met" : "Not Met", why: c.why, evidenceLines: c.evidenceLines.map((n) => `L${n}`) })),
  };
}

export function evaluationDetail(ctx: AppContext, row: EvalRow) {
  return EvaluationDetail.parse({ ...evaluationView(ctx, row), voice: voiceView(ctx, row) });
}

export const getEvaluationRow = (ctx: AppContext, id: string) => ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.id, id)).get();

export function mustEvaluation(ctx: AppContext, id: string) {
  const row = getEvaluationRow(ctx, id);
  if (!row) throw new HttpError(404, `Evaluation ${id} not found`);
  return row;
}

export function nextEvaluationId(ctx: AppContext): string {
  // A Demo Control Center reset removes a run's evaluations but keeps their AI and audit rows: never hand out one of those ids again.
  const floor = readDemoRun(ctx.db)?.evaluationFloor ?? 0;
  const max = ctx.db.select({ id: schema.evaluations.id }).from(schema.evaluations).where(like(schema.evaluations.id, "EV-89%")).all().reduce((m, r) => Math.max(m, Number(r.id.slice(3))), Math.max(89000, floor));
  return `EV-${max + 1}`;
}

const rubricFor = (channel: string) => (/voice/i.test(channel) ? "QA-Voice v2.7" : "QA-Digital v3.2");

export interface EvalSource {
  source: "survey" | "live";
  surveyId?: string;
  chatId?: string;
  channel: string;
  ticketId: string | null;
  agentName: string | null;
  score: number | null;
  text: string;
  /** A Live survey: the chat the AI runs are metered against, so the Live provider and the Live budget apply. Not stored on the evaluation. */
  aiChatId?: string;
}

/** Runs the evaluate task with escalation, stores the evaluation and meters every call. */
async function createEvaluation(ctx: AppContext, s: EvalSource, actor: string): Promise<{ row: EvalRow; auditId: string }> {
  const id = nextEvaluationId(ctx);
  const out = await ctx.ai.run("evaluate", { surveyId: s.surveyId ?? null, source: s.source, channel: s.channel, ticketId: s.ticketId, score: s.score, text: s.text }, EvaluateOut, { evaluationId: id, actor, ...(s.aiChatId ? { chatId: s.aiChatId } : {}) });
  const [first, second] = out.calls;
  const stages = [
    { stage: "distilled", model: DISTILLED_VERSION, confidence: first.confidence },
    { stage: "reference", model: second ? REFERENCE_VERSION : null, confidence: second?.confidence ?? null },
  ];
  const e = out.output;
  const row = {
    id,
    source: s.source,
    surveyId: s.surveyId ?? null,
    agentName: s.agentName,
    channel: s.channel,
    finding: e.finding,
    rationale: e.rationale,
    evidence: e.evidence.join("\n"),
    rubricVersion: rubricFor(s.channel),
    modelVersion: second ? `${DISTILLED_VERSION}, then ${REFERENCE_VERSION}` : DISTILLED_VERSION,
    confidence: out.confidence,
    route: out.route,
    recommendation: e.recommendation,
    risk: e.risk,
    approvedBy: null,
    approvedAt: null,
    chatId: s.chatId ?? null,
    stages: JSON.stringify(stages),
    createdAt: new Date().toISOString(),
  } satisfies EvalRow;
  ctx.db.insert(schema.evaluations).values(row).run();
  const auditId = writeAudit(ctx.db, { actor, action: "evaluation.created", target: id, payload: { evaluationId: id, source: s.source, surveyId: s.surveyId ?? null, chatId: s.chatId ?? null, route: out.route, confidence: out.confidence, risk: e.risk, models: row.modelVersion } });
  ctx.bus.publish({ type: "evaluation.created", evaluationId: id, route: out.route });
  return { row, auditId };
}

const queue = serialQueue();

/** Starts an evaluation for a replied survey. Returns the existing one (duplicate) when the survey already has one. */
export function startSurveyEvaluation(ctx: AppContext, surveyId: string, actor: string) {
  return queue(async () => {
    const survey = ctx.db.select().from(schema.surveys).where(eq(schema.surveys.id, surveyId)).get();
    if (!survey) throw new HttpError(404, `Survey ${surveyId} not found`);
    const existing = ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.surveyId, surveyId)).get();
    if (existing) return { row: existing, duplicate: true, auditId: auditFor(ctx, existing.id) };
    if (survey.status !== "replied") throw new HttpError(409, `Survey ${surveyId} has no reply yet`);
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.customerId, survey.customerId)).get();
    const scripted = ctx.scenarios.surveys.surveys.find((v) => v.id === surveyId);
    const channel = scripted?.topic.split(" · ").at(-1)?.replace(/\s*\(.*\)$/, "") ?? (chat ? "WhatsApp" : "Email");
    const agent = chat?.agentId ? ctx.db.select().from(schema.agents).where(eq(schema.agents.id, chat.agentId)).get() : undefined;
    const aiChatId = liveChatOfSurvey(ctx, survey)?.id;
    const made = await createEvaluation(ctx, { source: "survey", surveyId, channel, ticketId: survey.ticketId, agentName: agent?.name ?? null, score: survey.score, text: survey.replyText ?? "", aiChatId }, actor);
    return { row: made.row, duplicate: false, auditId: made.auditId };
  });
}

function auditFor(ctx: AppContext, evaluationId: string) {
  const a = ctx.db.select({ id: schema.auditEvents.id, action: schema.auditEvents.action }).from(schema.auditEvents).where(eq(schema.auditEvents.target, evaluationId)).orderBy(asc(sql`rowid`)).all().find((x) => x.action === "evaluation.created");
  return a?.id ?? writeAudit(ctx.db, { actor: "system", action: "evaluation.duplicate_ignored", target: evaluationId, payload: { evaluationId } });
}

/** POST /v1/evaluations: survey, post_call or live. */
export async function startEvaluation(ctx: AppContext, body: StartEvaluation, actor: string) {
  if (body.source === "survey") return startSurveyEvaluation(ctx, body.surveyId, actor);
  if (body.source === "post_call") {
    const rows = ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.source, "post_call")).all();
    const hit = rows.find((r) => evaluationView(ctx, r).ticketId === body.ticketId);
    if (!hit) throw new HttpError(404, `No completed call with a transcript found for ticket ${body.ticketId}`);
    return { row: hit, duplicate: true, auditId: auditFor(ctx, hit.id) };
  }
  return queue(async () => {
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, body.chatId)).get();
    if (!chat) throw new HttpError(404, `Chat ${body.chatId} not found`);
    const existing = ctx.db.select().from(schema.evaluations).where(eq(schema.evaluations.chatId, chat.id)).get();
    if (existing) return { row: existing, duplicate: true, auditId: auditFor(ctx, existing.id) };
    const msgs = ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, chat.id)).orderBy(asc(sql`rowid`)).all();
    const agent = chat.agentId ? ctx.db.select().from(schema.agents).where(eq(schema.agents.id, chat.agentId)).get() : undefined;
    const text = msgs.map((m) => `${m.sender}: ${m.text}`).join("\n");
    const made = await createEvaluation(ctx, { source: "live", chatId: chat.id, channel: "WhatsApp", ticketId: stateOf(chat).close?.ticketId ?? null, agentName: agent?.name ?? null, score: null, text }, actor);
    return { row: made.row, duplicate: false, auditId: made.auditId };
  });
}

export type ApproveResult = { ok: true; evaluationId: string; approver: string; approvedAt: string; auditId: string } | { ok: false; code: "already_approved" | "approval_not_required" | "review_pending"; error: string; approvedBy?: string | null; approvedAt?: string | null };

/**
 * Records the human approval of a high-risk recommendation: approver (the signed-in agent, or "admin"), time, and an audit row.
 * Until then the recommendation stays blocked.
 */
export function approveRecommendation(ctx: AppContext, id: string, approver: string, note?: string): ApproveResult {
  const row = mustEvaluation(ctx, id);
  if (row.risk !== "high") return { ok: false, code: "approval_not_required", error: "This recommendation is low risk and needs no approval." };
  if (row.approvedBy) return { ok: false, code: "already_approved", error: `Already approved by ${titleCase(row.approvedBy)}.`, approvedBy: row.approvedBy, approvedAt: row.approvedAt };
  if (row.route === "human_reviewer" && !reviewOf(ctx, id)) return { ok: false, code: "review_pending", error: "The human review for this evaluation is still pending." };
  const approvedAt = new Date().toISOString();
  ctx.db.update(schema.evaluations).set({ approvedBy: approver, approvedAt }).where(eq(schema.evaluations.id, id)).run();
  const auditId = writeAudit(ctx.db, { actor: approver, action: "evaluation.recommendation_approved", target: id, payload: { evaluationId: id, approver, approvedAt, risk: row.risk, ...(note ? { note } : {}) } });
  ctx.bus.publish({ type: "evaluation.approved", evaluationId: id, approver, auditId });
  return { ok: true, evaluationId: id, approver, approvedAt, auditId };
}
