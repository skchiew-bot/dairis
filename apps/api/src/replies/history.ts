import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { detectException, isGreetingOnly, isWaitingNote, nameWords } from "@dairis/scenarios";
import type { AppContext } from "../context.js";
import { listsOf } from "./rules.js";
import { readReplySettings } from "./settings.js";
import { isLiveScenarioId } from "../live/world.js";
import { channelRules } from "../chats/channels.js";
import type { InteractionChannel } from "@dairis/contracts";

export const LIVE_SERVICE_PREFIX = "wa-live-";
export const LIVE_INTERVENTION_PREFIX = "wai-live-";

/** The live month of whatsapp-cost.yaml (December): demo deliveries always count there, whatever the machine clock says. */
export const liveMonth = (ctx: Pick<AppContext, "scenarios">) => (ctx.scenarios.waCost.periods.find((p) => p.period === "live") ?? ctx.scenarios.waCost.periods.at(-1)!).month;

export const queueOfScenario = (ctx: Pick<AppContext, "scenarios">, scenarioId: string) => ctx.scenarios.chats.find((s) => s.id === scenarioId)?.queue ?? (isLiveScenarioId(ctx, scenarioId) ? ctx.scenarios.live.brand.team : "Kirana Care EN");
export const numberOfQueue = (ctx: Pick<AppContext, "scenarios">, queue: string) => ctx.scenarios.waCost.businessNumbers.find((n) => n.queues.includes(queue))?.id ?? ctx.scenarios.waCost.businessNumbers[0].id;

type ChatLike = { id: string; scenarioId: string; customerId: string; channel: InteractionChannel };

/**
 * One wa_service_messages row for a delivered outbound message (agent or Airis). charged is decided in time order:
 * the first free allowance per number per month are free, and nothing is charged before the charging date.
 * The avoidable rule is the locked method applied to the text: greeting-only, a waiting note, or a part sent within 10 s of the previous
 * outbound message in the conversation, unless it carries an exception.
 */
export function recordServiceMessage(ctx: AppContext, chat: ChatLike, sender: "agent" | "airis", text: string, at: string) {
  // Only a channel that charges per message (WhatsApp) has service-message rows (docs/agent-activity.md section 6).
  if (!channelRules(chat.channel).messagingCost) return;
  // Live (Sutera Pay) chats are not part of the Kirana WhatsApp cost figures.
  if (isLiveScenarioId(ctx, chat.scenarioId)) return;
  const wa = ctx.scenarios.waCost;
  const queue = queueOfScenario(ctx, chat.scenarioId);
  const numberId = numberOfQueue(ctx, queue);
  const month = liveMonth(ctx);
  const names = nameWords(ctx.db.select({ n: schema.customers.nameFull }).from(schema.customers).where(eq(schema.customers.id, chat.customerId)).get()?.n);
  const lists = listsOf(ctx);
  const exceptions = readReplySettings(ctx).exceptions;
  const prev = ctx.db.select({ at: schema.waServiceMessages.at, text: schema.waServiceMessages.text }).from(schema.waServiceMessages).where(eq(schema.waServiceMessages.conversationId, chat.id)).orderBy(desc(sql`rowid`)).get();
  let rule: string | null = null;
  if (detectException(text, exceptions)) rule = null;
  else if (isGreetingOnly(text, names, lists)) rule = "greeting_only";
  else if (isWaitingNote(text, names, lists)) rule = "waiting_note";
  else if (prev && Date.parse(at) - Date.parse(prev.at) >= 0 && Date.parse(at) - Date.parse(prev.at) <= 10_000) rule = "merge";
  const n = ctx.db.select({ n: sql<number>`count(*)` }).from(schema.waServiceMessages).where(and(eq(schema.waServiceMessages.numberId, numberId), eq(schema.waServiceMessages.month, month))).get()!.n;
  ctx.db.insert(schema.waServiceMessages).values({ id: `${LIVE_SERVICE_PREFIX}${randomUUID()}`, at, month, numberId, queue, conversationId: chat.id, sender, text, avoidableRule: rule, charged: month >= wa.chargingStarts.slice(0, 7) && n >= wa.freeAllowance }).run();
}

/**
 * One reply_interventions row (AU1). originals are the texts before the change; finalText is what the customer got. The log feeds the
 * WhatsApp Cost figures (messages avoided), so a channel with no per-message charge (Live Chat) holds and merges replies without a row.
 */
export function logIntervention(
  ctx: AppContext,
  chat: ChatLike,
  entry: {
    kind: string;
    rule: string | null;
    originals: string[];
    finalText: string | null;
    avoided?: number;
    actorType?: "agent" | "airis" | "bot";
    actorId: string;
    at: string;
    // Message optimization (docs/behavioral-intelligence.md 5.7): the advice row and the decision row share advice_id.
    id?: string;
    adviceId?: string | null;
    recommendation?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
    outcome?: "confirmed" | "estimated" | null;
  },
): string | null {
  if (!loggedChannel(ctx, chat)) return null;
  const queue = queueOfScenario(ctx, chat.scenarioId);
  const id = entry.id ?? `${LIVE_INTERVENTION_PREFIX}${randomUUID()}`;
  ctx.db
    .insert(schema.replyInterventions)
    .values({ id, at: entry.at, chatId: chat.id, queue, numberId: numberOfQueue(ctx, queue), actorType: entry.actorType ?? "agent", actorId: entry.actorId, kind: entry.kind, rule: entry.rule, originals: JSON.stringify(entry.originals), finalText: entry.finalText, messagesAvoided: entry.avoided ?? 0, adviceId: entry.adviceId ?? null, recommendation: entry.recommendation ?? null, approvedBy: entry.approvedBy ?? null, approvedAt: entry.approvedAt ?? null, outcome: entry.outcome ?? null })
    .run();
  return id;
}

/** Whether a chat's interventions are logged: a channel that charges per message (WhatsApp), Simulator (Kirana) chats only. */
export const loggedChannel = (ctx: AppContext, chat: Pick<ChatLike, "channel" | "scenarioId">) => !!channelRules(chat.channel).messagingCost && !isLiveScenarioId(ctx, chat.scenarioId);
