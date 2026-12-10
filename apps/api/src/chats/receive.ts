import { eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { InteractionChannel } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import type { AppContext } from "../context.js";
import { worldOfCustomerId } from "../live/world.js";
import { tryAssign } from "./assign.js";
import { keepWarmOnQueue } from "./keepWarm.js";
import { openChatOf, scenarioForCustomer } from "./views.js";
import { runChatIdOf } from "../demo/run.js";

type CustomerRow = typeof schema.customers.$inferSelect;

/** One customer message from any channel route, after the route has matched the customer (by phone or by email address). */
export interface InboundMessage {
  channel: InteractionChannel;
  /** The channel's own message id. A repeat is a duplicate and changes nothing. */
  messageId: string;
  customer: CustomerRow;
  text: string;
}

export interface Received {
  messageId: string;
  chatId: string;
  duplicate: boolean;
  assignedTo: string | null;
}

/**
 * Receives one customer message, the same way for WhatsApp, Live Chat and Email (docs/agent-activity.md section 7):
 * a repeated message id is ignored; otherwise the customer's open chat on this channel is continued, or a new one is created with
 * `chats.channel` set; the message is stored and published; the chat is assigned if it can be (channelRules decides whether it needs
 * a slot); the step engine counts the reply; a customer waiting for a free slot is kept warm; and `webhook.message_received` is
 * audited with the channel as actor.
 */
export async function receiveCustomerMessage(ctx: AppContext, m: InboundMessage): Promise<Received> {
  const { customer, channel } = m;
  const dup = ctx.db.select().from(schema.messages).where(eq(schema.messages.id, m.messageId)).get();
  if (dup) {
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, dup.chatId)).get();
    return { messageId: m.messageId, chatId: dup.chatId, duplicate: true, assignedTo: chat?.agentId ?? null };
  }

  const now = new Date().toISOString();
  let chat = openChatOf(ctx.db, customer.id, channel);
  let created = false;
  if (!chat) {
    const sc = scenarioForCustomer(ctx, customer.id);
    // The scripted id (C-1002) until a Demo Control Center set has run; then this run's fresh id (C-1102), see demo/run.ts.
    let id = sc ? runChatIdOf(ctx.db, sc) : "";
    const taken = (x: string) => !!ctx.db.select().from(schema.chats).where(eq(schema.chats.id, x)).get();
    if (!id || taken(id)) {
      let n = ctx.db.select({ n: sql<number>`count(*)` }).from(schema.chats).get()!.n + 1001;
      while (taken(`C-${n}`)) n++;
      id = `C-${n}`;
    }
    const emotion = (sc?.steps.find((s) => s.step === 0)?.airis as { emotion?: string } | undefined)?.emotion ?? null;
    ctx.db.insert(schema.chats).values({ id, customerId: customer.id, agentId: null, scenarioId: sc?.id ?? "adhoc", world: worldOfCustomerId(customer.id), channel, section: "warm", step: 0, verified: false, emotion, closeReason: null, caseAction: null, createdAt: now }).run();
    chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!;
    created = true;
  }
  const chatId = chat.id;

  ctx.db.insert(schema.messages).values({ id: m.messageId, chatId, sender: "customer", text: m.text, tag: null, checkResult: null, sentAt: now }).run();
  ctx.bus.publish({ type: "message.received", chatId, from: "customer", text: m.text });

  const assigned = chat.agentId ? null : tryAssign(ctx.db, chatId);
  if (assigned) ctx.bus.publish(assigned);
  const assignedTo = assigned?.type === "chat.assigned" ? assigned.agentId : chat.agentId;
  // Airis counts the reply, checks it for abuse and moves the scripted step on.
  await ctx.engine.onCustomerMessage(chatId, m.text, m.messageId);
  // Every slot is busy: Airis tells the customer they are in the queue (once; the scheduler sends the one follow-up). Never for Email.
  if (assignedTo === null) await ctx.engine.exclusive(chatId, () => keepWarmOnQueue(ctx, chatId));

  writeAudit(ctx.db, {
    actor: `channel:${channel}`,
    action: "webhook.message_received",
    target: chatId,
    payload: { messageId: m.messageId, customerId: customer.id, phone: customer.phoneMasked, channel, chatCreated: created, assignedTo, queued: assignedTo === null },
  });
  return { messageId: m.messageId, chatId, duplicate: false, assignedTo };
}

/** "***0123": the last four digits of a sender the routes could not match, for the unknown-customer audit row. */
export const maskedPhone = (digitsOnly: string) => `***${digitsOnly.slice(-4)}`;
/** "a***@example.com": an email sender the route could not match. */
export const maskedEmail = (address: string) => {
  const [local, domain] = address.split("@");
  return `${(local ?? "").slice(0, 1)}***@${domain ?? ""}`;
};
