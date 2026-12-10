import { and, eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { writeAudit } from "../audit/index.js";
import type { AppContext } from "../context.js";
import { postMessage } from "../airis/messages.js";
import { patchState, stateOf } from "../airis/state.js";
import { channelRules } from "./channels.js";

/**
 * Kept Warm (reminders.yaml keepWarm): while a customer waits for a free slot, Airis tells them they are in the queue,
 * once on arrival and once more if they are still waiting followUpAfterSeconds later. Nothing once an agent has the chat.
 * KEEP_WARM=off turns it off (the unit tests and the older test stacks set it). Call both under the chat's lock.
 */
const AIRIS = "airis";

export const keepWarmOn = (ctx: AppContext) => (ctx.env.KEEP_WARM ?? "").trim().toLowerCase() !== "off";

/**
 * A chat waiting for a free slot whose customer has written (a Live chat exists a moment before its opener arrives). A channel that takes
 * no slot (Email) never waits for one, so it is never kept warm.
 */
const waitingChat = (ctx: AppContext, chatId: string) => {
  const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  if (!chat || chat.agentId || chat.section === "ended" || !channelRules(chat.channel).takesSlot) return undefined;
  const wrote = ctx.db.select({ id: schema.messages.id }).from(schema.messages).where(and(eq(schema.messages.chatId, chatId), eq(schema.messages.sender, "customer"))).get();
  return wrote ? chat : undefined;
};

function send(ctx: AppContext, chatId: string, kind: "first" | "follow_up", text: string, at: string) {
  postMessage(ctx, chatId, AIRIS, text, ctx.scenarios.reminders.keepWarm.tag, null, at);
  writeAudit(ctx.db, { actor: AIRIS, action: "airis.kept_warm", target: chatId, payload: { kind } });
}

/** The first message, when a queued chat has not had one yet: from the webhook on arrival, and from the scheduler for a chat
 * that was already waiting (for example when the API restarted). True when it went out. */
export function keepWarmOnQueue(ctx: AppContext, chatId: string, now: Date = new Date()): boolean {
  if (!keepWarmOn(ctx)) return false;
  const chat = waitingChat(ctx, chatId);
  if (!chat || stateOf(chat).keptWarm) return false;
  const at = now.toISOString();
  patchState(ctx.db, chatId, { keptWarm: { firstAt: at, followUps: 0 } });
  send(ctx, chatId, "first", ctx.scenarios.reminders.keepWarm.first, at);
  return true;
}

/** The one follow-up, when the customer is still waiting followUpAfterSeconds after the first. True when it went out. */
export function keepWarmFollowUp(ctx: AppContext, chatId: string, now: Date = new Date()): boolean {
  if (!keepWarmOn(ctx)) return false;
  const chat = waitingChat(ctx, chatId);
  const kept = chat && stateOf(chat).keptWarm;
  if (!chat || !kept || kept.followUps > 0) return false;
  if (now.getTime() - Date.parse(kept.firstAt) < ctx.scenarios.reminders.keepWarm.followUpAfterSeconds * 1000) return false;
  const at = now.toISOString();
  patchState(ctx.db, chatId, { keptWarm: { ...kept, followUps: 1 } });
  send(ctx, chatId, "follow_up", ctx.scenarios.reminders.keepWarm.followUp, at);
  return true;
}
