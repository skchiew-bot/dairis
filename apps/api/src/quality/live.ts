import { eq, inArray } from "drizzle-orm";
import { schema } from "@dairis/db";
import { LiveCoverageMetrics, LiveImprovementsMetrics, LiveRoutingMetrics, LiveSpendMetrics, type MeasuredBasis } from "@dairis/contracts";
import type { z } from "zod";
import { priceRmPer1K } from "../ai/prices.js";
import { HttpError, type AppContext } from "../context.js";
import { LIVE_CUSTOMER_PREFIX } from "../live/world.js";
import { worldOfEvaluation } from "./evaluations.js";
import { fmt, monthLabel, round } from "./format.js";

/**
 * Quality and ROI for a Live (ewallet) session: every figure is measured from Live rows (ai_usage of Live chats, Live evaluations, Live reviews).
 * Nothing here reads metrics.yaml, so no simulated figure reaches Live. docs/live-ewallet.md "Quality and ROI".
 */

/** WhatsApp cost history rows belong to the WhatsApp Cost tab, never to these figures. */
const WA_USAGE_PREFIX = "use-wa-";

/** YYYY-MM of an ISO time, in Malaysia time. */
export const monthOf = (iso: string | Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date(iso)).slice(0, 7);

/** The month asked for, or the current one. */
export function liveMonth(month?: string, now = new Date()) {
  const m = month ?? monthOf(now);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new HttpError(400, `Not a month: ${m}`);
  return m;
}

export const measuredBasis = (month: string, emptyText: string | null): MeasuredBasis => ({ world: "ewallet", basis: "measured", label: `Measured · Live · ${monthLabel(month)}`, empty: emptyText !== null, emptyText });

type EvalRow = typeof schema.evaluations.$inferSelect;

/** Every Live evaluation (any month). */
export const liveEvaluationRows = (ctx: AppContext): EvalRow[] => ctx.db.select().from(schema.evaluations).all().filter((r) => worldOfEvaluation(ctx, r) === "ewallet");
const evaluationsIn = (ctx: AppContext, month: string) => liveEvaluationRows(ctx).filter((r) => monthOf(r.createdAt) === month);

/** ai_usage rows of Live chats in the month. */
export function liveUsage(ctx: AppContext, month: string) {
  const chats = ctx.db.select({ id: schema.chats.id }).from(schema.chats).where(eq(schema.chats.world, "ewallet"));
  return ctx.db.select().from(schema.aiUsage).where(inArray(schema.aiUsage.chatId, chats)).all().filter((r) => !r.id.startsWith(WA_USAGE_PREFIX) && monthOf(r.at) === month);
}

/** Live survey replies of the month: what Live evaluations start from. */
const liveReplies = (ctx: AppContext, month: string) =>
  ctx.db.select().from(schema.surveys).where(eq(schema.surveys.status, "replied")).all().filter((s) => s.customerId.startsWith(LIVE_CUSTOMER_PREFIX) && !!s.repliedAt && monthOf(s.repliedAt) === month);

const rmText = (n: number) => fmt(n, n > 0 && n < 1 ? 4 : 2);
const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`;
const taskLabel = (task: string) => {
  const s = task.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export function liveCoverage(ctx: AppContext, month?: string): z.infer<typeof LiveCoverageMetrics> {
  const m = liveMonth(month);
  const evals = evaluationsIn(ctx, m);
  const replies = liveReplies(ctx, m);
  const usage = liveUsage(ctx, m);
  const human = liveEvaluationRows(ctx).filter((r) => r.route === "human_reviewer");
  const reviewed = human.filter((r) => ctx.db.select({ id: schema.reviews.id }).from(schema.reviews).where(eq(schema.reviews.evaluationId, r.id)).get()).length;
  const cost = usage.reduce((a, u) => a + u.costRm, 0);
  const tin = usage.reduce((a, u) => a + u.tokensIn, 0);
  const tout = usage.reduce((a, u) => a + u.tokensOut, 0);
  const providers = [...new Set(usage.map((u) => u.provider))];
  const empty = evals.length === 0 && usage.length === 0 && replies.length === 0;
  return LiveCoverageMetrics.parse({
    month: m,
    monthLabel: `Measured · Live · ${monthLabel(m)}`,
    measured: measuredBasis(m, empty ? "No Live activity yet this month. Figures appear as Live chats, surveys and evaluations run." : null),
    inScope: replies.length,
    evaluated: evals.length,
    coverage: replies.length ? Math.min(1, evals.length / replies.length) : 0,
    heads: [
      { key: "live_evaluations", label: "Live Evaluations", value: fmt(evals.length), note: `Started from ${plural(replies.length, "Live survey reply", "Live survey replies")} this month`, accent: false },
      { key: "human_review", label: "Sent to Human Review", value: fmt(human.length), note: `${fmt(human.length - reviewed)} pending, ${fmt(reviewed)} reviewed`, accent: false },
      { key: "ai_spend", label: "AI Spend", value: `RM ${rmText(cost)}`, note: providers.length ? `Measured on ${providers.join(" and ")}` : "No AI calls yet", accent: true },
      { key: "ai_calls", label: "AI Calls Metered", value: fmt(usage.length), note: `${fmt(tin)} tokens in · ${fmt(tout)} out`, accent: false },
    ],
    disclosure: "Every figure here is measured from Live activity: AI usage, evaluations and reviews. No simulated figure is shown.",
  });
}

export function liveSpend(ctx: AppContext, month?: string): z.infer<typeof LiveSpendMetrics> {
  const m = liveMonth(month);
  const usage = liveUsage(ctx, m);
  let inCost = 0;
  let outCost = 0;
  for (const r of usage) {
    // Same split as the Simulator's: the model's price when known, else in proportion to the tokens.
    const price = priceRmPer1K(r.model);
    const i = price ? Math.min(r.costRm, (r.tokensIn / 1000) * price.in) : r.tokensIn + r.tokensOut > 0 ? (r.costRm * r.tokensIn) / (r.tokensIn + r.tokensOut) : 0;
    inCost += i;
    outCost += Math.max(0, r.costRm - i);
  }
  const tin = usage.reduce((a, u) => a + u.tokensIn, 0);
  const tout = usage.reduce((a, u) => a + u.tokensOut, 0);
  const min = usage.reduce((a, u) => a + u.transcriptionMin, 0);
  const total = usage.reduce((a, u) => a + u.costRm, 0);
  const line = (key: string, item: string, calls: number, volume: string, costRm: number) => ({ key, item, calls, volume, costRm: round(costRm, 6), cost: rmText(costRm) });

  const tasks = new Map<string, { calls: number; tokens: number; cost: number }>();
  const models = new Map<string, { provider: string; model: string; calls: number; costRm: number }>();
  for (const r of usage) {
    const t = tasks.get(r.task) ?? { calls: 0, tokens: 0, cost: 0 };
    tasks.set(r.task, { calls: t.calls + 1, tokens: t.tokens + r.tokensIn + r.tokensOut, cost: t.cost + r.costRm });
    const k = `${r.provider}|${r.model}`;
    const mm = models.get(k) ?? { provider: r.provider, model: r.model, calls: 0, costRm: 0 };
    models.set(k, { ...mm, calls: mm.calls + 1, costRm: mm.costRm + r.costRm });
  }
  const byTask = [...tasks.entries()].sort((a, b) => b[1].cost - a[1].cost || a[0].localeCompare(b[0])).map(([task, t]) => line(task, taskLabel(task), t.calls, `${fmt(t.tokens)} tokens`, t.cost));

  const evals = evaluationsIn(ctx, m);
  const evalIds = new Set(evals.map((e) => e.id));
  const evalCost = usage.filter((u) => u.evaluationId && evalIds.has(u.evaluationId)).reduce((a, u) => a + u.costRm, 0);
  return LiveSpendMetrics.parse({
    month: m,
    measured: measuredBasis(m, usage.length ? null : "No AI calls in Live yet this month. Spend appears here as Live chats run."),
    lines: [line("input_tokens", "Input tokens", usage.length, fmt(tin), inCost), line("output_tokens", "Output tokens", usage.length, fmt(tout), outCost)],
    byTask,
    models: [...models.values()].map((x) => ({ ...x, costRm: round(x.costRm, 6) })),
    totalAiCostRm: round(total, 6),
    evaluations: evals.length,
    costPerEvaluationRm: evals.length ? round(evalCost / evals.length, 6) : null,
    aiUsage: { rows: usage.length, evaluations: evals.length, tokensIn: tin, tokensOut: tout, transcriptionMin: min, costRm: round(total, 6) },
    totalRow: { label: "Total AI Cost", volume: plural(usage.length, "call", "calls"), cost: rmText(total) },
    footnote: "Measured from the ai_usage rows of Live chats: the real model when a key is set, the Mock provider otherwise (which costs nothing).",
  });
}

const ROUTES = [
  ["distilled_only", "Distilled model only", (t: string) => `Confidence at or above ${t} on first pass`],
  ["reference_model", "Escalated to reference model", (t: string) => `Below ${t} on the first model`],
  ["human_reviewer", "Escalated to human reviewer", (t: string) => `Still below ${t} on the reference model`],
] as const;

export function liveRouting(ctx: AppContext, month?: string): z.infer<typeof LiveRoutingMetrics> {
  const m = liveMonth(month);
  const evals = evaluationsIn(ctx, m);
  const t = ctx.ai.threshold.toFixed(2);
  const total = evals.length;
  return LiveRoutingMetrics.parse({
    month: m,
    measured: measuredBasis(m, total ? null : "No Live evaluations yet. A Live survey reply of 3 or below, or one that says the issue is unresolved, starts one."),
    total,
    threshold: ctx.ai.threshold,
    routes: ROUTES.map(([route, label, tip]) => {
      const count = evals.filter((e) => e.route === route).length;
      const share = total ? count / total : 0;
      const shareLabel = `${(share * 100).toFixed(1)}%`;
      return { route, label, count, share, shareLabel, tooltip: tip(t), valueLabel: `${fmt(count)} · ${shareLabel}` };
    }),
    footnote: `Live evaluations this month. Below the ${t} confidence threshold a result goes to the reference model, then to a human reviewer if still below.`,
  });
}

export function liveImprovements(month?: string): z.infer<typeof LiveImprovementsMetrics> {
  const m = liveMonth(month);
  const text = "No process fix from a Live finding has been measured yet.";
  return LiveImprovementsMetrics.parse({ month: m, measured: measuredBasis(m, text), improvements: [], footnote: text });
}
