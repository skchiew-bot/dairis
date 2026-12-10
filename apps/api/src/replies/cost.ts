import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { SavingsSplit, WaBaseline, WaInterventionList, WaLlmCallList, WaOverview, WaReconciliation, WaRoi, WaServiceMessageList } from "@dairis/contracts";
import type { z } from "zod";
import { HttpError, type AppContext } from "../context.js";
import { liveMonth, queueOfScenario } from "./history.js";
import { readReplySettings } from "./settings.js";
import { readWhatsAppRates } from "./rates.js";

/** The WhatsApp Cost figures (docs/reply-consolidation.md sections 6 and 7). Everything is computed from the log tables; the web only formats. */
export const PAGE_SIZE = 50;
const ROI_TASKS = ["context_analysis", "suggest_reply"];

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const rm = (n: number) => `${n < 0 ? "-" : ""}RM ${Math.abs(n).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const all = <T>(ctx: AppContext, q: ReturnType<typeof sql>) => ctx.db.all(q) as T[];

// Seeded history never changes (the tables are append-only and the seed runs once), so its totals are worked out once per database.
// Rows made in this run have their own id prefixes, are few, and are read live through the primary key.
const LIVE_SERVICE = sql`(id >= 'wa-live-' AND id < 'wa-live.')`;
const LIVE_INTERVENTION_ROW = sql`(id >= 'wai-live-' AND id < 'wai-live.')`;
const SEEDED_USAGE = sql`(id >= 'use-wa-' AND id < 'use-wa.')`;
/** Same expressions as the page indexes in packages/db/src/ddl.ts, so the lists read in index order. */
const LIVE_USAGE = sql`(NOT (id >= 'use-wa-' AND id < 'use-wa.'))`;
const seededStore = new WeakMap<object, Map<string, unknown>>();
function seededOnce<T>(ctx: AppContext, key: string, compute: () => T): T {
  const m = seededStore.get(ctx.db) ?? new Map<string, unknown>();
  seededStore.set(ctx.db, m);
  if (!m.has(key)) m.set(key, compute());
  return m.get(key) as T;
}

/** queue of a live chat: from its service rows, else the chat's scenario. Seeded conversations are matched in SQL instead. */
function liveQueueMap(ctx: AppContext): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of all<{ c: string; q: string }>(ctx, sql`SELECT conversation_id AS c, queue AS q FROM wa_service_messages WHERE ${LIVE_SERVICE} GROUP BY conversation_id`)) m.set(r.c, r.q);
  for (const c of ctx.db.select({ id: schema.chats.id, s: schema.chats.scenarioId }).from(schema.chats).all()) if (!m.has(c.id)) m.set(c.id, queueOfScenario(ctx, c.s));
  return m;
}

const numbers = (ctx: AppContext) => ctx.scenarios.waCost.businessNumbers;
const chargingMonth = (ctx: AppContext) => ctx.scenarios.waCost.chargingStarts.slice(0, 7);
const allQueues = (ctx: AppContext) => numbers(ctx).flatMap((n) => n.queues);

/** Meta saving for one number and month (spec section 7): max(0, sent + avoided - allowance) - max(0, sent - allowance), times the rate. Zero before charging starts. */
export function metaSaving(sent: number, avoided: number, allowance: number, rate: number, charging = true): number {
  if (!charging) return 0;
  return (Math.max(0, sent + avoided - allowance) - Math.max(0, sent - allowance)) * rate;
}

interface MonthNumber { month: string; numberId: string; sent: number; charged: number; avoidable: number; conversations: number; avoided: number }

/** One cell of the counts: a month, a business number and a queue. */
interface Cell { month: string; numberId: string; queue: string; sent: number; charged: number; avoidable: number; conversations: number; avoided: number }

/** The counts per month, number and queue for the rows in one chunk (seeded history, or the rows made in this run), from the log tables. */
function cellsOf(ctx: AppContext, live: boolean): Cell[] {
  const maxRow = (table: string, lo: string, hi: string) => all<{ m: number | null }>(ctx, sql`SELECT max(rowid) AS m FROM ${sql.raw(table)} WHERE id >= ${lo} AND id < ${hi}`)[0].m ?? 0;
  // The seeded rows are the first ones in each table, so "rowid up to the last seeded one" reads the covering index without touching the table.
  const msgWhere = live ? LIVE_SERVICE : sql`rowid <= ${maxRow("wa_service_messages", "wa-h-", "wa-h.")}`;
  const ivWhere = live ? LIVE_INTERVENTION_ROW : sql`rowid <= ${maxRow("reply_interventions", "wai-h-", "wai-h.")}`;
  const cells = new Map<string, Cell>();
  const cell = (month: string, numberId: string, queue: string) => {
    const k = `${month}|${numberId}|${queue}`;
    if (!cells.has(k)) cells.set(k, { month, numberId, queue, sent: 0, charged: 0, avoidable: 0, conversations: 0, avoided: 0 });
    return cells.get(k)!;
  };
  for (const r of all<{ month: string; numberId: string; queue: string; sent: number; charged: number; avoidable: number }>(ctx, sql`SELECT month, number_id AS numberId, queue, count(*) AS sent, sum(charged) AS charged, sum(avoidable_rule IS NOT NULL) AS avoidable FROM wa_service_messages WHERE ${msgWhere} GROUP BY month, number_id, queue`)) Object.assign(cell(r.month, r.numberId, r.queue), { sent: r.sent, charged: r.charged, avoidable: r.avoidable });
  // A conversation sits in one queue, so counting per queue and adding up counts every conversation once.
  for (const r of all<{ month: string; numberId: string; queue: string; n: number }>(ctx, sql`SELECT month, number_id AS numberId, queue, count(DISTINCT conversation_id) AS n FROM wa_service_messages WHERE ${msgWhere} GROUP BY month, number_id, queue`)) cell(r.month, r.numberId, r.queue).conversations = r.n;
  for (const r of all<{ month: string; numberId: string; queue: string; n: number }>(ctx, sql`SELECT ${live ? liveMonth(ctx) : sql`substr(at, 1, 7)`} AS month, number_id AS numberId, queue, sum(messages_avoided) AS n FROM reply_interventions WHERE ${ivWhere} GROUP BY 1, number_id, queue`)) cell(r.month, r.numberId, r.queue).avoided = r.n;
  return [...cells.values()];
}
const allCells = (ctx: AppContext): Cell[] => [...seededOnce(ctx, "cells", () => cellsOf(ctx, false)), ...cellsOf(ctx, true)];

/** Per month and number counts from the log tables, optionally for one queue. */
function monthNumberCounts(ctx: AppContext, queue: string | null): MonthNumber[] {
  const cells = allCells(ctx).filter((c) => !queue || c.queue === queue);
  return ctx.scenarios.waCost.periods.flatMap((p) => numbers(ctx).map((n) => {
    const rows = cells.filter((c) => c.month === p.month && c.numberId === n.id);
    const sum = (f: (c: Cell) => number) => rows.reduce((a, c) => a + f(c), 0);
    return { month: p.month, numberId: n.id, sent: sum((c) => c.sent), charged: sum((c) => c.charged), avoidable: sum((c) => c.avoidable), conversations: sum((c) => c.conversations), avoided: sum((c) => c.avoided) };
  }));
}

/** Whole-number sent counts (the allowance is per business number, whatever queue is shown). */
function wholeSent(ctx: AppContext): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of allCells(ctx)) out.set(`${c.month}|${c.numberId}`, (out.get(`${c.month}|${c.numberId}`) ?? 0) + c.sent);
  return out;
}

interface LlmMonth { calls: number; cacheHits: number; tokensIn: number; tokensOut: number; tokensCached: number; fullHistoryTokensEst: number; costRm: number; roiCostRm: number }
type LlmRow = { month: string; task: string; hit: number; n: number; tin: number; tout: number; tc: number; fh: number; cost: number };
const LLM_COLUMNS = sql`task, cache_hit AS hit, count(*) AS n, sum(tokens_in) AS tin, sum(tokens_out) AS tout, sum(tokens_cached) AS tc, sum(coalesce(full_history_tokens_est, 0)) AS fh, sum(cost_rm) AS cost`;

function llmByMonth(ctx: AppContext, queue: string | null): Map<string, LlmMonth> {
  const seeded = seededOnce(ctx, `llm|${queue}`, () => all<LlmRow>(ctx, queue
    ? sql`SELECT substr(at, 1, 7) AS month, ${LLM_COLUMNS} FROM ai_usage WHERE ${SEEDED_USAGE} AND chat_id IN (SELECT conversation_id FROM wa_service_messages WHERE queue = ${queue}) GROUP BY 1, task, cache_hit`
    : sql`SELECT substr(at, 1, 7) AS month, ${LLM_COLUMNS} FROM ai_usage WHERE ${SEEDED_USAGE} GROUP BY 1, task, cache_hit`));
  // Everything else with a chat id was made in this run, in the live month.
  const qm = queue ? liveQueueMap(ctx) : null;
  const liveRows = qm
    ? all<LlmRow & { chatId: string }>(ctx, sql`SELECT ${liveMonth(ctx)} AS month, chat_id AS chatId, ${LLM_COLUMNS} FROM ai_usage WHERE chat_id IS NOT NULL AND NOT ${SEEDED_USAGE} GROUP BY chat_id, task, cache_hit`).filter((r) => qm.get(r.chatId) === queue)
    : all<LlmRow>(ctx, sql`SELECT ${liveMonth(ctx)} AS month, ${LLM_COLUMNS} FROM ai_usage WHERE chat_id IS NOT NULL AND NOT ${SEEDED_USAGE} GROUP BY task, cache_hit`);
  const out = new Map<string, LlmMonth>();
  for (const r of [...seeded, ...liveRows]) {
    const m = out.get(r.month) ?? { calls: 0, cacheHits: 0, tokensIn: 0, tokensOut: 0, tokensCached: 0, fullHistoryTokensEst: 0, costRm: 0, roiCostRm: 0 };
    out.set(r.month, m);
    if (r.hit) m.cacheHits += r.n;
    else m.calls += r.n;
    m.tokensIn += r.tin;
    m.tokensOut += r.tout;
    m.tokensCached += r.tc;
    m.fullHistoryTokensEst += r.fh;
    m.costRm += r.cost;
    if (ROI_TASKS.includes(r.task)) m.roiCostRm += r.cost;
  }
  return out;
}

export function overview(ctx: AppContext, queue: string | null): z.infer<typeof WaOverview> {
  const wa = ctx.scenarios.waCost;
  if (queue && !allQueues(ctx).includes(queue)) throw new HttpError(400, `Unknown queue "${queue}"`);
  const counts = monthNumberCounts(ctx, queue);
  const whole = wholeSent(ctx);
  const llm = llmByMonth(ctx, queue);
  const months = wa.periods.map((p) => {
    const rows = counts.filter((c) => c.month === p.month);
    const l = llm.get(p.month);
    const conversations = rows.reduce((a, r) => a + r.conversations, 0);
    const sent = rows.reduce((a, r) => a + r.sent, 0);
    const avoidable = rows.reduce((a, r) => a + r.avoidable, 0);
    const avoided = rows.reduce((a, r) => a + r.avoided, 0);
    const charging = p.month >= chargingMonth(ctx);
    const saving = rows.reduce((a, r) => a + metaSaving(whole.get(`${p.month}|${r.numberId}`) ?? r.sent, r.avoided, wa.freeAllowance, wa.rateRm, charging), 0);
    const costRm = round(rows.reduce((a, r) => a + r.charged, 0) * wa.rateRm);
    const llmCost = l?.costRm ?? 0;
    return {
      month: p.month,
      monthLabel: p.label,
      period: p.period,
      conversations,
      serviceMessages: sent,
      repliesPerConversation: conversations ? round(sent / conversations) : 0,
      avoidableReplies: avoidable,
      avoidableRate: sent ? round(avoidable / sent, 4) : 0,
      messagesAvoided: avoided,
      metaCostRm: costRm,
      metaSavingRm: round(saving),
      llm: { calls: l?.calls ?? 0, cacheHits: l?.cacheHits ?? 0, tokensIn: l?.tokensIn ?? 0, tokensOut: l?.tokensOut ?? 0, tokensCached: l?.tokensCached ?? 0, fullHistoryTokensEst: l?.fullHistoryTokensEst ?? 0, costRm: round(llmCost, 4), costPerConversationRm: l && conversations ? round(llmCost / conversations, 6) : 0 },
      netSavingRm: round(saving - (l?.roiCostRm ?? 0), 4),
      byNumber: rows.map((r) => {
        const free = Math.min(r.sent, wa.freeAllowance);
        const whole1 = whole.get(`${p.month}|${r.numberId}`) ?? r.sent;
        return { month: p.month, monthLabel: p.label, period: p.period, numberId: r.numberId, serviceMessages: queue ? r.sent : whole1, freeAllowance: wa.freeAllowance, freeUsed: queue ? free : Math.min(whole1, wa.freeAllowance), charged: r.charged, chargingActive: charging, metaCostRm: round(r.charged * wa.rateRm) };
      }),
    };
  });
  return { rateRm: wa.rateRm, freeAllowance: wa.freeAllowance, numbers: numbers(ctx), queues: allQueues(ctx), queue, months, savings: savingsSplit(ctx, queue), simulated: true };
}

/**
 * Message optimization savings in the live month (docs/behavioral-intelligence.md 5.7), from the decision rows of reply_interventions:
 * confirmed (the agent took the advice, so a message did not go out) and estimated (an avoidable message went out as written), each
 * priced per business number with the configured WhatsApp rates and free allowance. The two are never added together.
 */
export function savingsSplit(ctx: AppContext, queue: string | null): SavingsSplit {
  const rates = readWhatsAppRates(ctx);
  const month = liveMonth(ctx);
  const charging = month >= chargingMonth(ctx);
  const rows = all<{ numberId: string; outcome: string; n: number; avoided: number }>(ctx, sql`SELECT number_id AS numberId, outcome, count(*) AS n, sum(messages_avoided) AS avoided FROM reply_interventions WHERE ${LIVE_INTERVENTION_ROW} AND outcome IS NOT NULL ${queue ? sql`AND queue = ${queue}` : sql``} GROUP BY number_id, outcome`);
  const whole = wholeSent(ctx);
  const out = { confirmedMessages: 0, confirmedRm: 0, estimatedMessages: 0, estimatedRm: 0 };
  for (const n of numbers(ctx)) {
    const sent = whole.get(`${month}|${n.id}`) ?? 0;
    const confirmed = rows.filter((r) => r.numberId === n.id && r.outcome === "confirmed").reduce((a, r) => a + r.avoided, 0);
    const estimated = rows.filter((r) => r.numberId === n.id && r.outcome === "estimated").reduce((a, r) => a + r.n, 0);
    out.confirmedMessages += confirmed;
    out.estimatedMessages += estimated;
    out.confirmedRm += metaSaving(sent, confirmed, rates.freePerNumberPerMonth, rates.ratePerMessageRm, charging);
    // An estimated message was sent: what it would have saved is priced as if it had not gone out.
    out.estimatedRm += metaSaving(Math.max(0, sent - estimated), estimated, rates.freePerNumberPerMonth, rates.ratePerMessageRm, charging);
  }
  return { ...out, confirmedRm: round(out.confirmedRm, 4), estimatedRm: round(out.estimatedRm, 4), ratePerMessageRm: rates.ratePerMessageRm, freePerNumberPerMonth: rates.freePerNumberPerMonth };
}

/** How much of its month a period covers: the live month runs to its history date (6 Dec), the others are whole. */
function monthFraction(p: { month: string; historyUntil?: string | null }): number {
  if (!p.historyUntil) return 1;
  const [y, m] = [Number(p.month.slice(0, 4)), Number(p.month.slice(5, 7))];
  return Math.min(1, Number(p.historyUntil.slice(8, 10)) / new Date(Date.UTC(y, m, 0)).getUTCDate());
}

/**
 * Service messages a month, across all numbers, at which the Meta saving covers the LLM and running cost, at the observed avoidable share a
 * (avoided / sent) and LLM cost per message l. The volume is split evenly over the numbers. Per number the saving is
 * (max(0, s(1 + a) - allowance) - max(0, s - allowance)) x rate. Above the allowance that is a x s x rate, so the volume is running / (a x rate - l).
 * Below it the free allowance is added back in: (running + numbers x allowance x rate) / (rate x (1 + a) - l).
 */
export function breakEvenVolume(o: { avoidedShare: number; llmPerMessageRm: number; runningCostRm: number; rate: number; allowance: number; numbers: number }): number | null {
  const { avoidedShare: a, llmPerMessageRm: l, runningCostRm: run, rate, allowance, numbers: n } = o;
  if (a <= 0 || a * rate - l <= 0) return null;
  if (run <= 0) return 0;
  const above = run / (a * rate - l);
  if (above / n >= allowance) return Math.ceil(above);
  return Math.ceil((run + n * allowance * rate) / (rate * (1 + a) - l));
}

export function roi(ctx: AppContext): z.infer<typeof WaRoi> {
  const wa = ctx.scenarios.waCost;
  const s = readReplySettings(ctx);
  const periods = wa.periods.filter((p) => p.period !== "baseline");
  const counts = monthNumberCounts(ctx, null);
  const whole = wholeSent(ctx);
  const llm = llmByMonth(ctx, null);
  const monthly = periods.map((p) => {
    const rows = counts.filter((c) => c.month === p.month);
    const saving = rows.reduce((a, r) => a + metaSaving(whole.get(`${p.month}|${r.numberId}`) ?? r.sent, r.avoided, wa.freeAllowance, wa.rateRm), 0);
    const llmSpend = llm.get(p.month)?.roiCostRm ?? 0;
    const running = round(s.runningCostRmPerMonth * monthFraction(p));
    return { month: p.month, monthLabel: p.label, messagesAvoided: rows.reduce((a, r) => a + r.avoided, 0), metaSavingRm: round(saving), llmSpendRm: round(llmSpend, 4), runningCostRm: running, netRm: round(saving - llmSpend - running) };
  });
  const sum = (f: (m: (typeof monthly)[number]) => number) => monthly.reduce((a, m) => a + f(m), 0);
  const avoided = sum((m) => m.messagesAvoided);
  const saving = round(sum((m) => m.metaSavingRm));
  const llmSpend = round(sum((m) => m.llmSpendRm), 4);
  const running = round(sum((m) => m.runningCostRm));
  const net = round(saving - llmSpend - running);

  // The run rate is the latest month (December, every queue on), scaled to a whole month.
  const last = periods.at(-1)!;
  const frac = monthFraction(last);
  const lastRows = counts.filter((c) => c.month === last.month);
  const runSaving = lastRows.reduce((a, r) => a + metaSaving((whole.get(`${last.month}|${r.numberId}`) ?? r.sent) / frac, r.avoided / frac, wa.freeAllowance, wa.rateRm), 0);
  const runLlm = (llm.get(last.month)?.roiCostRm ?? 0) / frac;
  const netMonthly = round(runSaving - runLlm - s.runningCostRmPerMonth);
  const benefit = round(net - s.devCostRm);
  // Payback needs a positive monthly net: development cost divided by it. Otherwise it is not reached.
  const paybackMonths = netMonthly > 0 ? round(s.devCostRm / netMonthly, 1) : null;
  const lastSent = lastRows.reduce((a, r) => a + r.sent, 0);
  const lastAvoided = lastRows.reduce((a, r) => a + r.avoided, 0);
  const breakEven = lastSent > 0 ? breakEvenVolume({ avoidedShare: lastAvoided / lastSent, llmPerMessageRm: (llm.get(last.month)?.roiCostRm ?? 0) / lastSent, runningCostRm: s.runningCostRmPerMonth, rate: wa.rateRm, allowance: wa.freeAllowance, numbers: numbers(ctx).length }) : null;
  return {
    fromMonth: periods[0].month,
    toMonth: last.month,
    lines: [
      { key: "messages_avoided", label: "Messages Avoided", value: avoided, valueLabel: avoided.toLocaleString("en-MY"), drill: { log: "interventions", query: { kind: "merged_sent" } } },
      { key: "meta_saving", label: "Meta Saving", value: saving, valueLabel: rm(saving), drill: { log: "interventions", query: { kind: "merged_sent" } } },
      { key: "llm_spend", label: "LLM Spend", value: llmSpend, valueLabel: rm(llmSpend), drill: { log: "llm-calls", query: { task: "context_analysis" } } },
      { key: "running_cost", label: "Running Cost", value: running, valueLabel: rm(running), drill: null },
      { key: "net_monthly", label: "Net per Month", value: netMonthly, valueLabel: rm(netMonthly), drill: null },
      { key: "dev_cost", label: "Development Cost", value: s.devCostRm, valueLabel: rm(s.devCostRm), drill: null },
      { key: "net_benefit", label: "Net Benefit to Date", value: benefit, valueLabel: rm(benefit), drill: null },
      { key: "payback", label: "Payback", value: paybackMonths ?? 0, valueLabel: paybackMonths === null ? "Not Reached" : `${paybackMonths.toFixed(1)} months`, drill: null },
      { key: "break_even", label: "Break-Even Volume", value: breakEven ?? 0, valueLabel: breakEven === null ? "Not Reached" : `${breakEven.toLocaleString("en-MY")} messages a month`, drill: null },
    ],
    monthly,
    paybackMonths,
    breakEvenMessagesPerMonth: breakEven,
    formula: "Meta saving per number and month = (max(0, sent + avoided - 1,000) - max(0, sent - 1,000)) x RM 0.0564, because the first 1,000 service messages per number each month are free. Net per month = the latest month scaled to a whole month: Meta saving - LLM spend (context analysis and suggested replies) - running cost. Payback = development cost / net per month, when net per month is positive. Break-even volume = the service messages a month, across all numbers, at which the Meta saving covers LLM spend and running cost, at the avoidable share and LLM cost per message seen in the latest month; the free allowance per number is added back in when the volume is that low.",
    simulated: true,
  };
}

const RULE_TEXT: Array<[z.infer<typeof WaBaseline>["method"]["rules"][number]["rule"], string]> = [
  ["greeting_only", "A reply that is only a greeting or thanks (after removing the customer's name, at most 12 words)."],
  ["waiting_note", "A waiting note such as \"let me check\" that is later followed by the answer."],
  ["merge", "A reply sent within 10 seconds of the previous outbound message in the same conversation."],
  ["exception_link", "Never avoidable: the reply carries a link."],
  ["exception_document", "Never avoidable: the reply carries a document."],
  ["exception_payment", "Never avoidable: the reply carries payment instructions."],
  ["exception_legal", "Never avoidable: the reply carries a legal disclaimer."],
  ["exception_topic_change", "Never avoidable: the topic changed between the replies."],
];

/** The locked Sep-Oct baseline. Figures come from the immutable service rows; the method is the YAML phrase lists as of the lock. */
export function baseline(ctx: AppContext): z.infer<typeof WaBaseline> {
  const wa = ctx.scenarios.waCost;
  const months = wa.periods.filter((p) => p.period === "baseline").map((p) => p.month);
  const counts = monthNumberCounts(ctx, null).filter((c) => months.includes(c.month));
  const method = {
    definition: wa.baselineLock.definition.trim(),
    rules: RULE_TEXT.map(([rule, description]) => ({ rule, description })),
    phraseListsSha256: createHash("sha256").update(JSON.stringify({ greetingPhrases: wa.greetingPhrases, greetingFillerWords: wa.greetingFillerWords, waitingNotePhrases: wa.waitingNotePhrases, exceptions: wa.exceptions.map((e) => ({ kind: e.kind, patterns: e.patterns })) })).digest("hex"),
  };
  const figures = counts.map((c) => {
    const charging = c.month >= chargingMonth(ctx);
    // What avoiding every avoidable reply would have saved: sent falls by the avoidable replies and they count as avoided.
    const potential = metaSaving(c.sent - c.avoidable, c.avoidable, wa.freeAllowance, wa.rateRm, charging);
    return { month: c.month, numberId: c.numberId, conversations: c.conversations, serviceMessages: c.sent, avoidableReplies: c.avoidable, charged: c.charged, potentialSavingRm: round(potential) };
  });
  const body = { months, locked: true as const, lockedAt: wa.baselineLock.lockedAt, lockedBy: wa.baselineLock.lockedBy, method, figures };
  return { ...body, sha256: createHash("sha256").update(JSON.stringify({ months, method, figures })).digest("hex") };
}

export function reconciliation(ctx: AppContext): z.infer<typeof WaReconciliation> {
  const wa = ctx.scenarios.waCost;
  const charged = new Map(monthNumberCounts(ctx, null).map((c) => [`${c.month}|${c.numberId}`, c.charged]));
  const rows = wa.periods.flatMap((p) => numbers(ctx).map((n) => {
    const counted = charged.get(`${p.month}|${n.id}`) ?? 0;
    const base = { month: p.month, monthLabel: p.label, numberId: n.id, counted };
    if (p.month < chargingMonth(ctx)) return { ...base, billed: null, billedRm: null, invoiceNo: null, variance: null, status: "not_charged" as const, statusLabel: "Not Charged (Before 1 Oct 2026)", note: null };
    const inv = wa.bspInvoices.find((i) => i.month === p.month && i.numberId === n.id);
    if (!inv || inv.billed === null) return { ...base, billed: null, billedRm: null, invoiceNo: null, variance: null, status: "invoice_due" as const, statusLabel: "Invoice Due Jan 2027", note: null };
    const variance = inv.billed - counted;
    if (variance === 0) return { ...base, billed: inv.billed, billedRm: inv.amountRm, invoiceNo: inv.invoiceNo, variance, status: "matched" as const, statusLabel: "Matched", note: null };
    const explained = inv.variance === variance && !!inv.note;
    return { ...base, billed: inv.billed, billedRm: inv.amountRm, invoiceNo: inv.invoiceNo, variance, status: explained ? ("explained_variance" as const) : ("unexplained_variance" as const), statusLabel: explained ? "Explained Variance" : "Unexplained Variance", note: explained ? inv.note : null };
  }));
  return { rows, simulated: true };
}

// ---------- logs (paged lists and CSV rows share one query) ----------

type Filters = { [k: string]: string | number | undefined };

function interventionWhere(ctx: AppContext, f: Filters) {
  const w = [sql`1 = 1`];
  if (f.month) w.push(sql`(CASE WHEN ${LIVE_INTERVENTION_ROW} THEN ${liveMonth(ctx)} ELSE substr(at, 1, 7) END) = ${f.month}`);
  if (f.queue) w.push(sql`queue = ${f.queue}`);
  if (f.kind) w.push(sql`kind = ${f.kind}`);
  if (f.rule) w.push(sql`rule = ${f.rule}`);
  if (f.chatId) w.push(sql`chat_id = ${f.chatId}`);
  return sql.join(w, sql` AND `);
}

export function interventionRows(ctx: AppContext, f: Filters, page: number | null): { total: number; items: z.infer<typeof WaInterventionList>["items"] } {
  const where = interventionWhere(ctx, f);
  const total = all<{ n: number }>(ctx, sql`SELECT count(*) AS n FROM reply_interventions WHERE ${where}`)[0].n;
  const limit = page ? sql`LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}` : sql``;
  const rows = all<{ id: string; at: string; chatId: string; queue: string; numberId: string; actorType: "agent" | "airis" | "bot"; actorId: string; kind: string; rule: string | null; originals: string; finalText: string | null; messagesAvoided: number }>(ctx, sql`SELECT id, at, chat_id AS chatId, queue, number_id AS numberId, actor_type AS actorType, actor_id AS actorId, kind, rule, originals, final_text AS finalText, messages_avoided AS messagesAvoided FROM reply_interventions WHERE ${where} ORDER BY ${LIVE_INTERVENTION_ROW} DESC, at DESC, rowid DESC ${limit}`);
  return { total, items: rows.map((r) => ({ ...r, kind: r.kind as never, rule: r.rule as never, originals: JSON.parse(r.originals) as string[], live: r.id.startsWith("wai-live-") })) };
}

export function llmCallRows(ctx: AppContext, f: Filters, page: number | null): { total: number; items: z.infer<typeof WaLlmCallList>["items"] } {
  const w = [sql`chat_id IS NOT NULL`];
  if (f.month) w.push(sql`(CASE WHEN ${SEEDED_USAGE} THEN substr(at, 1, 7) ELSE ${liveMonth(ctx)} END) = ${f.month}`);
  if (f.chatId) w.push(sql`chat_id = ${f.chatId}`);
  if (f.task) w.push(sql`task = ${f.task}`);
  const where = sql.join(w, sql` AND `);
  const total = all<{ n: number }>(ctx, sql`SELECT count(*) AS n FROM ai_usage WHERE ${where}`)[0].n;
  const limit = page ? sql`LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}` : sql``;
  const rows = all<{ id: string; at: string; chatId: string | null; task: string; model: string; tokensIn: number; tokensOut: number; tokensCached: number; fullHistoryTokensEst: number | null; cacheHit: number; costRm: number }>(ctx, sql`SELECT id, at, chat_id AS chatId, task, model, tokens_in AS tokensIn, tokens_out AS tokensOut, tokens_cached AS tokensCached, full_history_tokens_est AS fullHistoryTokensEst, cache_hit AS cacheHit, cost_rm AS costRm FROM ai_usage WHERE ${where} ORDER BY ${LIVE_USAGE} DESC, at DESC, rowid DESC ${limit}`);
  return { total, items: rows.map((r) => ({ ...r, cacheHit: !!r.cacheHit, live: !r.id.startsWith("use-wa-") })) };
}

export function serviceMessageRows(ctx: AppContext, f: Filters, page: number | null): { total: number; items: z.infer<typeof WaServiceMessageList>["items"] } {
  const w = [sql`1 = 1`];
  if (f.month) w.push(sql`month = ${f.month}`);
  if (f.numberId) w.push(sql`number_id = ${f.numberId}`);
  if (f.avoidable === "true") w.push(sql`avoidable_rule IS NOT NULL`);
  if (f.avoidable === "false") w.push(sql`avoidable_rule IS NULL`);
  const where = sql.join(w, sql` AND `);
  const total = all<{ n: number }>(ctx, sql`SELECT count(*) AS n FROM wa_service_messages WHERE ${where}`)[0].n;
  const limit = page ? sql`LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}` : sql``;
  const rows = all<{ id: string; at: string; month: string; numberId: string; queue: string; conversationId: string; sender: "agent" | "airis" | "bot"; text: string; avoidableRule: string | null; charged: number }>(ctx, sql`SELECT id, at, month, number_id AS numberId, queue, conversation_id AS conversationId, sender, text, avoidable_rule AS avoidableRule, charged FROM wa_service_messages WHERE ${where} ORDER BY ${LIVE_SERVICE} DESC, at DESC, rowid DESC ${limit}`);
  return { total, items: rows.map((r) => ({ ...r, avoidableRule: r.avoidableRule as never, charged: !!r.charged })) };
}

// ---------- CSV (opens in Excel: UTF-8 with a byte order mark, CRLF, quoted fields, no formulas) ----------

const cell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  // A cell that starts with = + - @ would run as a formula in Excel.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
export const toCsv = (header: string[], rows: unknown[][]) => `﻿${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;

export function exportCsv(ctx: AppContext, kind: "interventions" | "llm-calls" | "service-messages" | "roi", f: Filters): { csv: string; rows: number } {
  if (kind === "interventions") {
    const { items } = interventionRows(ctx, f, null);
    return { csv: toCsv(["id", "at", "chat_id", "queue", "number_id", "actor_type", "actor_id", "kind", "rule", "originals", "final_text", "messages_avoided", "live"], items.map((r) => [r.id, r.at, r.chatId, r.queue, r.numberId, r.actorType, r.actorId, r.kind, r.rule, r.originals.join(" || "), r.finalText, r.messagesAvoided, r.live])), rows: items.length };
  }
  if (kind === "llm-calls") {
    const { items } = llmCallRows(ctx, f, null);
    return { csv: toCsv(["id", "at", "chat_id", "task", "model", "tokens_in", "tokens_out", "tokens_cached", "full_history_tokens_est", "cache_hit", "cost_rm", "live"], items.map((r) => [r.id, r.at, r.chatId, r.task, r.model, r.tokensIn, r.tokensOut, r.tokensCached, r.fullHistoryTokensEst, r.cacheHit, r.costRm, r.live])), rows: items.length };
  }
  if (kind === "service-messages") {
    const { items } = serviceMessageRows(ctx, f, null);
    return { csv: toCsv(["id", "at", "month", "number_id", "queue", "conversation_id", "sender", "text", "avoidable_rule", "charged"], items.map((r) => [r.id, r.at, r.month, r.numberId, r.queue, r.conversationId, r.sender, r.text, r.avoidableRule, r.charged])), rows: items.length };
  }
  const r = roi(ctx);
  return { csv: toCsv(["month", "messages_avoided", "meta_saving_rm", "llm_spend_rm", "running_cost_rm", "net_rm"], r.monthly.map((m) => [m.month, m.messagesAvoided, m.metaSavingRm, m.llmSpendRm, m.runningCostRm, m.netRm])), rows: r.monthly.length };
}
