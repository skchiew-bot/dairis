import { asc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { tokensEst } from "@dairis/scenarios";
import type { AppContext } from "../context.js";
import { stateOf } from "../airis/state.js";
import { recentTranscript } from "../airis/check.js";
import { queueOfScenario } from "./history.js";
import { readReplySettings } from "./settings.js";
import { isLiveScenarioId } from "../live/world.js";
import { channelRules } from "../chats/channels.js";
import type { InteractionChannel } from "@dairis/contracts";

type ChatLike = { id: string; scenarioId: string; state: string; channel: InteractionChannel };

/** Reply consolidation is on for the chat's queue (Settings, or REPLY_CONSOLIDATION=off as the default), on a channel that holds and merges replies. */
export const consolidationOn = (ctx: AppContext, chat: Pick<ChatLike, "scenarioId" | "channel">) => {
  // Email has no reply hold and merge: each reply is one email (docs/agent-activity.md section 6).
  if (!channelRules(chat.channel).holdAndMerge) return false;
  // Live (Sutera Pay) chats send each reply at once: the Kirana queue settings do not apply to them.
  if (isLiveScenarioId(ctx, chat.scenarioId)) return false;
  const queue = queueOfScenario(ctx, chat.scenarioId);
  return readReplySettings(ctx).queues.some((q) => q.queue === queue && q.enabled);
};

/** The number of customer messages so far: the version of the chat's analysis. */
export const customerMessageCount = (ctx: AppContext, chatId: string) =>
  ctx.db.select({ n: sql<number>`count(*)` }).from(schema.messages).where(sql`${schema.messages.chatId} = ${chatId} AND ${schema.messages.sender} = 'customer'`).get()!.n;

/** LM3: an estimate of the full history in tokens (4 characters per token), stored beside what was actually sent. */
export function fullHistoryTokens(ctx: AppContext, chatId: string): number {
  const rows = ctx.db.select({ t: schema.messages.text }).from(schema.messages).where(eq(schema.messages.chatId, chatId)).orderBy(asc(schema.messages.sentAt)).all();
  return rows.reduce((a, r) => a + tokensEst(r.t), 0);
}

/**
 * LM3: with consolidation on, every chat AI call gets { summary, last } (the rolling summary and the last 4 customer-facing messages), never the
 * full history. With it off the input is returned unchanged, so existing behaviour and token counts stay as they were.
 */
export function chatInput<T extends object>(ctx: AppContext, chat: ChatLike, base: T): T | (T & { summary: string; last: Array<{ sender: string; text: string }> }) {
  if (!consolidationOn(ctx, chat)) return base;
  return { ...base, summary: stateOf(chat).analysis?.summary ?? "", last: recentTranscript(ctx, chat.id, 4) };
}

/** Metering metadata for a chat AI call: the chat id, and the full-history estimate when consolidation is on. */
export function chatMeta(ctx: AppContext, chat: ChatLike): { chatId: string; fullHistoryTokensEst?: number } {
  return consolidationOn(ctx, chat) ? { chatId: chat.id, fullHistoryTokensEst: fullHistoryTokens(ctx, chat.id) } : { chatId: chat.id };
}
