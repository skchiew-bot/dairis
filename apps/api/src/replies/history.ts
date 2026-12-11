import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { detectException, isGreetingOnly, isWaitingNote, nameWords } from "@dairis/scenarios";
import type { AppContext } from "../context.js";
import { listsOf } from "./rules.js";
import { readReplySettings } from "./settings.js";
import { isLiveScenarioId } from "../live/world.js";

export const LIVE_SERVICE_PREFIX = "wa-live-";
export const LIVE_INTERVENTION_PREFIX = "wai-live-";
/** Rows of Live (ewallet) chats, in their own tables (docs/live-ewallet.md "WhatsApp Cost"). */
export const EWALLET_SERVICE_PREFIX = "wa-ew-";
export const EWALLET_INTERVENTION_PREFIX = "wai-ew-";

/** The month of an ISO time in Malaysia (UTC+8): a Live send counts in the month it was really sent. */
export const klMonth = (at: string) => new Date(Date.parse(at) + 8 * 3600_000).toISOString().slice(0, 7);

/** The live month of whatsapp-cost.yaml (December): demo deliveries always count there, whatever the machine clock says. */
export const liveMonth = (ctx: Pick<AppContext, "scenarios">) => (ctx.scenarios.waCost.periods.find((p) => p.period === "live") ?? ctx.scenarios.waCost.periods.at(-1)!).month;

export const queueOfScenario = (ctx: Pick<AppContext, "scenarios">, scenarioId: string) => ctx.scenarios.chats.find((s) => s.id === scenarioId)?.queue ?? (isLiveScenarioId(ctx, scenarioId) ? ctx.scenarios.live.brand.team : "Kirana Care EN");
export const numberOfQueue = (ctx: Pick<AppContext, "scenarios">, queue: string) => ctx.scenarios.waCost.businessNumbers.find((n) => n.queues.includes(queue))?.id ?? ctx.scenarios.waCost.businessNumbers[0].id;

type ChatLike = { id: string; scenarioId: string; customerId: string };

/**
 * One wa_service_messages row for a delivered outbound message (agent or Airis). charged is decided in time order:
 * the first free allowance per number per month are free, and nothing is charged before the charging date.
 * The avoidable rule is the locked method applied to the text: greeting-only, a waiting note, or a part sent within 10 s of the previous
 * outbound message in the conversation, unless it carries an exception.
 */
export function recordServiceMessage(ctx: AppContext, chat: ChatLike, sender: "agent" | "airis", text: string, at: string) {
  // Live (Sutera Pay) chats are metered in their own table, never in the Kirana WhatsApp cost figures.
  if (isLiveScenarioId(ctx, chat.scenarioId)) return recordLiveServiceMessage(ctx, chat, sender, text, at);
  const wa = ctx.scenarios.waCost;
  const queue = queueOfScenario(ctx, chat.scenarioId);
  const numberId = numberOfQueue(ctx, queue);
  const month = liveMonth(ctx);
  const prev = ctx.db.select({ at: schema.waServiceMessages.at, text: schema.waServiceMessages.text }).from(schema.waServiceMessages).where(eq(schema.waServiceMessages.conversationId, chat.id)).orderBy(desc(sql`rowid`)).get();
  const rule = avoidableRuleOf(ctx, chat, text, at, prev?.at ?? null);
  const n = ctx.db.select({ n: sql<number>`count(*)` }).from(schema.waServiceMessages).where(and(eq(schema.waServiceMessages.numberId, numberId), eq(schema.waServiceMessages.month, month))).get()!.n;
  ctx.db.insert(schema.waServiceMessages).values({ id: `${LIVE_SERVICE_PREFIX}${randomUUID()}`, at, month, numberId, queue, conversationId: chat.id, sender, text, avoidableRule: rule, charged: month >= wa.chargingStarts.slice(0, 7) && n >= wa.freeAllowance }).run();
}

/** The locked avoidable rule for one outbound text, or null: an exception never is; then greeting-only, a waiting note, or within 10 s of the previous outbound message. */
function avoidableRuleOf(ctx: AppContext, chat: ChatLike, text: string, at: string, prevAt: string | null): string | null {
  const names = nameWords(ctx.db.select({ n: schema.customers.nameFull }).from(schema.customers).where(eq(schema.customers.id, chat.customerId)).get()?.n);
  const lists = listsOf(ctx);
  if (detectException(text, readReplySettings(ctx).exceptions)) return null;
  if (isGreetingOnly(text, names, lists)) return "greeting_only";
  if (isWaitingNote(text, names, lists)) return "waiting_note";
  if (prevAt && Date.parse(at) - Date.parse(prevAt) >= 0 && Date.parse(at) - Date.parse(prevAt) <= 10_000) return "merge";
  return null;
}

/** One reply_interventions row (AU1). originals are the texts before the change; finalText is what the customer got. */
export function logIntervention(ctx: AppContext, chat: ChatLike, entry: { kind: string; rule: string | null; originals: string[]; finalText: string | null; avoided?: number; actorType?: "agent" | "airis" | "bot"; actorId: string; at: string }) {
  if (isLiveScenarioId(ctx, chat.scenarioId)) {
    const wa = ctx.scenarios.live.brand.whatsapp;
    ctx.db.insert(schema.ewalletReplyInterventions).values({ id: `${EWALLET_INTERVENTION_PREFIX}${randomUUID()}`, at: entry.at, chatId: chat.id, queue: ctx.scenarios.live.brand.team, numberId: wa.id, actorType: entry.actorType ?? "agent", actorId: entry.actorId, kind: entry.kind, rule: entry.rule, originals: JSON.stringify(entry.originals), finalText: entry.finalText, messagesAvoided: entry.avoided ?? 0 }).run();
    return;
  }
  const queue = queueOfScenario(ctx, chat.scenarioId);
  ctx.db.insert(schema.replyInterventions).values({ id: `${LIVE_INTERVENTION_PREFIX}${randomUUID()}`, at: entry.at, chatId: chat.id, queue, numberId: numberOfQueue(ctx, queue), actorType: entry.actorType ?? "agent", actorId: entry.actorId, kind: entry.kind, rule: entry.rule, originals: JSON.stringify(entry.originals), finalText: entry.finalText, messagesAvoided: entry.avoided ?? 0 }).run();
}

/**
 * One ewallet_wa_service_messages row for a reply delivered to a Live customer: the same locked avoidable rules and the same free allowance and
 * rate as the telco path, on the Sutera Pay business number, in the month the reply was really sent (Malaysia time).
 */
function recordLiveServiceMessage(ctx: AppContext, chat: ChatLike, sender: "agent" | "airis", text: string, at: string) {
  const wa = ctx.scenarios.waCost;
  const number = ctx.scenarios.live.brand.whatsapp;
  const month = klMonth(at);
  const t = schema.ewalletWaServiceMessages;
  const prev = ctx.db.select({ at: t.at }).from(t).where(eq(t.conversationId, chat.id)).orderBy(desc(sql`rowid`)).get();
  const rule = avoidableRuleOf(ctx, chat, text, at, prev?.at ?? null);
  const n = ctx.db.select({ n: sql<number>`count(*)` }).from(t).where(and(eq(t.numberId, number.id), eq(t.month, month))).get()!.n;
  ctx.db.insert(t).values({ id: `${EWALLET_SERVICE_PREFIX}${randomUUID()}`, at, month, numberId: number.id, queue: ctx.scenarios.live.brand.team, conversationId: chat.id, sender, text, avoidableRule: rule, charged: month >= wa.chargingStarts.slice(0, 7) && n >= wa.freeAllowance }).run();
}
