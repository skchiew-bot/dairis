import { sql } from "drizzle-orm";
import type { WaInterventionList, WaLlmCallList, WaLiveBaseline, WaLiveOverview, WaLiveReconciliation, WaLiveRoi, WaServiceMessageList } from "@dairis/contracts";
import type { z } from "zod";
import { HttpError, type AppContext } from "../context.js";
import { PAGE_SIZE, rm, round, toCsv } from "./cost.js";

/**
 * WhatsApp Cost for a Live (ewallet) session (docs/live-ewallet.md "WhatsApp Cost"). Every figure is measured from Live traffic only:
 * ewallet_wa_service_messages (each reply delivered to a Live customer), ewallet_reply_interventions, and the ai_usage rows of Live chats.
 * No simulated history, no locked baseline and no invoice: where the telco view shows those, Live says plainly that there are none.
 */

/** The customer side of Live is played by the model. Those calls would not exist with real customers, so they are not WhatsApp cost. */
export const CUSTOMER_SIDE_TASKS = ["play_customer", "survey_reply"] as const;

const all = <T>(ctx: AppContext, q: ReturnType<typeof sql>) => ctx.db.all(q) as T[];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthLabel = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
/** The month of ai_usage.at in Malaysia time, as the service rows store it. */
const KL_MONTH = sql`strftime('%Y-%m', at, '+8 hours')`;
const LIVE_CHATS = sql`(SELECT id FROM chats WHERE world = 'ewallet')`;
const LIVE_USAGE = sql`chat_id IN ${LIVE_CHATS} AND task NOT IN (${sql.join(CUSTOMER_SIDE_TASKS.map((t) => sql`${t}`), sql`, `)})`;

const number = (ctx: AppContext) => {
  const w = ctx.scenarios.live.brand.whatsapp;
  return { id: w.id, name: w.name, number: w.number, queues: [ctx.scenarios.live.brand.team] };
};
const copy = (ctx: AppContext) => ctx.scenarios.live.brand.whatsapp;

function checkQueue(ctx: AppContext, queue: string | null) {
  if (queue && !number(ctx).queues.includes(queue)) throw new HttpError(400, `Unknown queue "${queue}"`);
}

/** The measured months, oldest first. One queue in Live, so the queue filter only checks the name. */
function measuredMonths(ctx: AppContext): z.infer<typeof WaLiveOverview>["months"] {
  const wa = ctx.scenarios.waCost;
  const msgs = all<{ month: string; sent: number; charged: number; avoidable: number; conversations: number }>(ctx, sql`SELECT month, count(*) AS sent, sum(charged) AS charged, sum(avoidable_rule IS NOT NULL) AS avoidable, count(DISTINCT conversation_id) AS conversations FROM ewallet_wa_service_messages GROUP BY month`);
  const avoided = all<{ month: string; n: number }>(ctx, sql`SELECT ${KL_MONTH} AS month, sum(messages_avoided) AS n FROM ewallet_reply_interventions GROUP BY 1`);
  const llm = all<{ month: string; hit: number; n: number; tin: number; tout: number; tc: number; cost: number }>(ctx, sql`SELECT ${KL_MONTH} AS month, cache_hit AS hit, count(*) AS n, sum(tokens_in) AS tin, sum(tokens_out) AS tout, sum(tokens_cached) AS tc, sum(cost_rm) AS cost FROM ai_usage WHERE ${LIVE_USAGE} GROUP BY 1, cache_hit`);
  const months = [...new Set([...msgs.map((m) => m.month), ...avoided.map((a) => a.month), ...llm.map((l) => l.month)])].sort();
  return months.map((month) => {
    const m = msgs.find((x) => x.month === month) ?? { sent: 0, charged: 0, avoidable: 0, conversations: 0 };
    const l = llm.filter((x) => x.month === month);
    const sum = (f: (x: (typeof l)[number]) => number) => l.reduce((a, x) => a + f(x), 0);
    const cost = sum((x) => x.cost);
    return {
      month,
      monthLabel: monthLabel(month),
      conversations: m.conversations,
      serviceMessages: m.sent,
      repliesPerConversation: m.conversations ? round(m.sent / m.conversations) : 0,
      avoidableReplies: m.avoidable,
      avoidableRate: m.sent ? round(m.avoidable / m.sent, 4) : 0,
      messagesAvoided: avoided.find((x) => x.month === month)?.n ?? 0,
      freeAllowance: wa.freeAllowance,
      freeUsed: Math.min(m.sent, wa.freeAllowance),
      charged: m.charged,
      chargingActive: month >= wa.chargingStarts.slice(0, 7),
      metaCostRm: round(m.charged * wa.rateRm),
      llm: { calls: sum((x) => (x.hit ? 0 : x.n)), cacheHits: sum((x) => (x.hit ? x.n : 0)), tokensIn: sum((x) => x.tin), tokensOut: sum((x) => x.tout), tokensCached: sum((x) => x.tc), costRm: round(cost, 4), costPerConversationRm: m.conversations ? round(cost / m.conversations, 6) : 0 },
    };
  });
}

export function liveOverview(ctx: AppContext, queue: string | null): z.infer<typeof WaLiveOverview> {
  checkQueue(ctx, queue);
  const wa = ctx.scenarios.waCost;
  const n = number(ctx);
  const c = copy(ctx);
  return { world: "ewallet", measured: true, rateRm: wa.rateRm, freeAllowance: wa.freeAllowance, numbers: [n], queues: n.queues, queue, months: measuredMonths(ctx), source: c.source, noBaseline: c.noBaseline, empty: c.empty };
}

/** Measured spend only: there is no baseline, so no saving, net, payback or break-even. */
export function liveRoi(ctx: AppContext): z.infer<typeof WaLiveRoi> {
  const months = measuredMonths(ctx);
  const sum = (f: (m: (typeof months)[number]) => number) => months.reduce((a, m) => a + f(m), 0);
  const sent = sum((m) => m.serviceMessages);
  const avoided = sum((m) => m.messagesAvoided);
  const meta = round(sum((m) => m.metaCostRm));
  const llm = round(sum((m) => m.llm.costRm), 4);
  return {
    world: "ewallet",
    measured: true,
    baseline: null,
    note: copy(ctx).noBaseline,
    lines: [
      { key: "service_messages", label: "Service Messages Sent", value: sent, valueLabel: sent.toLocaleString("en-MY"), drill: { log: "service-messages", query: {} } },
      { key: "messages_avoided", label: "Messages Avoided", value: avoided, valueLabel: avoided.toLocaleString("en-MY"), drill: { log: "interventions", query: {} } },
      { key: "meta_cost", label: "Meta Cost", value: meta, valueLabel: rm(meta), drill: { log: "service-messages", query: {} } },
      { key: "llm_spend", label: "LLM Spend", value: llm, valueLabel: rm(llm), drill: { log: "llm-calls", query: {} } },
    ],
    monthly: months.map((m) => ({ month: m.month, monthLabel: m.monthLabel, serviceMessages: m.serviceMessages, messagesAvoided: m.messagesAvoided, metaCostRm: m.metaCostRm, llmSpendRm: m.llm.costRm })),
  };
}

export const liveBaseline = (ctx: AppContext): z.infer<typeof WaLiveBaseline> => ({ world: "ewallet", locked: false, baseline: null, note: copy(ctx).noBaseline });

/** Our measured charged count per month. Live is a simulation: there is no provider invoice to match it against. */
export function liveReconciliation(ctx: AppContext): z.infer<typeof WaLiveReconciliation> {
  const c = copy(ctx);
  const rows = measuredMonths(ctx).filter((m) => m.serviceMessages > 0).map((m) => ({ month: m.month, monthLabel: m.monthLabel, numberId: c.id, counted: m.charged, countedRm: m.metaCostRm, status: "no_invoice" as const, statusLabel: c.noInvoiceLabel }));
  return { world: "ewallet", measured: true, note: c.noInvoice, rows };
}

// ---------- logs: the telco item shapes, every row measured (live: true) ----------

type Filters = { [k: string]: string | number | undefined };
const limitOf = (page: number | null) => (page ? sql`LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}` : sql``);

export function liveInterventionRows(ctx: AppContext, f: Filters, page: number | null): { total: number; items: z.infer<typeof WaInterventionList>["items"] } {
  const w = [sql`1 = 1`];
  if (f.month) w.push(sql`${KL_MONTH} = ${f.month}`);
  if (f.queue) w.push(sql`queue = ${f.queue}`);
  if (f.kind) w.push(sql`kind = ${f.kind}`);
  if (f.rule) w.push(sql`rule = ${f.rule}`);
  if (f.chatId) w.push(sql`chat_id = ${f.chatId}`);
  const where = sql.join(w, sql` AND `);
  const total = all<{ n: number }>(ctx, sql`SELECT count(*) AS n FROM ewallet_reply_interventions WHERE ${where}`)[0].n;
  const rows = all<{ id: string; at: string; chatId: string; queue: string; numberId: string; actorType: "agent" | "airis" | "bot"; actorId: string; kind: string; rule: string | null; originals: string; finalText: string | null; messagesAvoided: number }>(ctx, sql`SELECT id, at, chat_id AS chatId, queue, number_id AS numberId, actor_type AS actorType, actor_id AS actorId, kind, rule, originals, final_text AS finalText, messages_avoided AS messagesAvoided FROM ewallet_reply_interventions WHERE ${where} ORDER BY at DESC, rowid DESC ${limitOf(page)}`);
  return { total, items: rows.map((r) => ({ ...r, kind: r.kind as never, rule: r.rule as never, originals: JSON.parse(r.originals) as string[], live: true })) };
}

export function liveLlmCallRows(ctx: AppContext, f: Filters, page: number | null): { total: number; items: z.infer<typeof WaLlmCallList>["items"] } {
  const w = [LIVE_USAGE];
  if (f.month) w.push(sql`${KL_MONTH} = ${f.month}`);
  if (f.chatId) w.push(sql`chat_id = ${f.chatId}`);
  if (f.task) w.push(sql`task = ${f.task}`);
  const where = sql.join(w, sql` AND `);
  const total = all<{ n: number }>(ctx, sql`SELECT count(*) AS n FROM ai_usage WHERE ${where}`)[0].n;
  const rows = all<{ id: string; at: string; chatId: string | null; task: string; model: string; tokensIn: number; tokensOut: number; tokensCached: number; fullHistoryTokensEst: number | null; cacheHit: number; costRm: number }>(ctx, sql`SELECT id, at, chat_id AS chatId, task, model, tokens_in AS tokensIn, tokens_out AS tokensOut, tokens_cached AS tokensCached, full_history_tokens_est AS fullHistoryTokensEst, cache_hit AS cacheHit, cost_rm AS costRm FROM ai_usage WHERE ${where} ORDER BY at DESC, rowid DESC ${limitOf(page)}`);
  return { total, items: rows.map((r) => ({ ...r, cacheHit: !!r.cacheHit, live: true })) };
}

export function liveServiceMessageRows(ctx: AppContext, f: Filters, page: number | null): { total: number; items: z.infer<typeof WaServiceMessageList>["items"] } {
  const w = [sql`1 = 1`];
  if (f.month) w.push(sql`month = ${f.month}`);
  if (f.numberId) w.push(sql`number_id = ${f.numberId}`);
  if (f.avoidable === "true") w.push(sql`avoidable_rule IS NOT NULL`);
  if (f.avoidable === "false") w.push(sql`avoidable_rule IS NULL`);
  const where = sql.join(w, sql` AND `);
  const total = all<{ n: number }>(ctx, sql`SELECT count(*) AS n FROM ewallet_wa_service_messages WHERE ${where}`)[0].n;
  const rows = all<{ id: string; at: string; month: string; numberId: string; queue: string; conversationId: string; sender: "agent" | "airis" | "bot"; text: string; avoidableRule: string | null; charged: number }>(ctx, sql`SELECT id, at, month, number_id AS numberId, queue, conversation_id AS conversationId, sender, text, avoidable_rule AS avoidableRule, charged FROM ewallet_wa_service_messages WHERE ${where} ORDER BY at DESC, rowid DESC ${limitOf(page)}`);
  return { total, items: rows.map((r) => ({ ...r, avoidableRule: r.avoidableRule as never, charged: !!r.charged })) };
}

/** The Live CSVs: the same columns as the telco logs; the ROI file holds the measured spend per month. */
export function liveExportCsv(ctx: AppContext, kind: "interventions" | "llm-calls" | "service-messages" | "roi", f: Filters): { csv: string; rows: number } {
  if (kind === "interventions") {
    const { items } = liveInterventionRows(ctx, f, null);
    return { csv: toCsv(["id", "at", "chat_id", "queue", "number_id", "actor_type", "actor_id", "kind", "rule", "originals", "final_text", "messages_avoided", "live"], items.map((r) => [r.id, r.at, r.chatId, r.queue, r.numberId, r.actorType, r.actorId, r.kind, r.rule, r.originals.join(" || "), r.finalText, r.messagesAvoided, r.live])), rows: items.length };
  }
  if (kind === "llm-calls") {
    const { items } = liveLlmCallRows(ctx, f, null);
    return { csv: toCsv(["id", "at", "chat_id", "task", "model", "tokens_in", "tokens_out", "tokens_cached", "full_history_tokens_est", "cache_hit", "cost_rm", "live"], items.map((r) => [r.id, r.at, r.chatId, r.task, r.model, r.tokensIn, r.tokensOut, r.tokensCached, r.fullHistoryTokensEst, r.cacheHit, r.costRm, r.live])), rows: items.length };
  }
  if (kind === "service-messages") {
    const { items } = liveServiceMessageRows(ctx, f, null);
    return { csv: toCsv(["id", "at", "month", "number_id", "queue", "conversation_id", "sender", "text", "avoidable_rule", "charged"], items.map((r) => [r.id, r.at, r.month, r.numberId, r.queue, r.conversationId, r.sender, r.text, r.avoidableRule, r.charged])), rows: items.length };
  }
  const r = liveRoi(ctx);
  return { csv: toCsv(["month", "service_messages", "messages_avoided", "meta_cost_rm", "llm_spend_rm"], r.monthly.map((m) => [m.month, m.serviceMessages, m.messagesAvoided, m.metaCostRm, m.llmSpendRm])), rows: r.monthly.length };
}
