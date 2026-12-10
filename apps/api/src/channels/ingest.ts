import { eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { writeAudit } from "../audit/index.js";
import type { AppContext } from "../context.js";
import { tryAssign } from "../chats/assign.js";
import { digits, openChatOf, scenarioForCustomer } from "../chats/views.js";
import { worldOfCustomerId } from "../live/world.js";
import { keepWarmOnQueue } from "../chats/keepWarm.js";

/** One message from any channel, after the channel's adapter has parsed it. */
export type IngestMessage = { id: string; from: string; text: string };
export type IngestResult = { messageId: string; chatId: string; duplicate: boolean; assignedTo: string | null };

/**
 * The single way a customer message enters Daisy: find the customer, find or open the chat,
 * store the message, assign an agent, and let Airis react. Behaviour is unchanged from the
 * original WhatsApp webhook; channel adapters now call this instead of repeating it.
 */
export async function ingestMessages(ctx: AppContext, channel: string, messages: IngestMessage[]) {
  const customers = ctx.db.select().from(schema.customers).all();
  const results: IngestResult[] = [];
  const unknown: string[] = [];

  for (const m of messages) {
    const from = digits(m.from);
    const customer = customers.find((c) => digits(c.phoneFull) === from);
    if (!customer) {
      unknown.push(`***${from.slice(-4)}`);
      continue;
    }

    const dup = ctx.db.select().from(schema.messages).where(eq(schema.messages.id, m.id)).get();
    if (dup) {
      const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, dup.chatId)).get();
      results.push({ messageId: m.id, chatId: dup.chatId, duplicate: true, assignedTo: chat?.agentId ?? null });
      continue;
    }

    const now = new Date().toISOString();
    let chat = openChatOf(ctx.db, customer.id);
    let created = false;
    if (!chat) {
      const sc = scenarioForCustomer(ctx, customer.id);
      let id = sc?.chatId ?? "";
      const taken = (x: string) => !!ctx.db.select().from(schema.chats).where(eq(schema.chats.id, x)).get();
      if (!id || taken(id)) {
        let n = ctx.db.select({ n: sql<number>`count(*)` }).from(schema.chats).get()!.n + 1001;
        while (taken(`C-${n}`)) n++;
        id = `C-${n}`;
      }
      const emotion = (sc?.steps.find((s) => s.step === 0)?.airis as { emotion?: string } | undefined)?.emotion ?? null;
      ctx.db.insert(schema.chats).values({ id, customerId: customer.id, agentId: null, scenarioId: sc?.id ?? "adhoc", world: worldOfCustomerId(customer.id), section: "warm", step: 0, verified: false, emotion, closeReason: null, caseAction: null, createdAt: now }).run();
      chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get()!;
      created = true;
    }

    ctx.db.insert(schema.messages).values({ id: m.id, chatId: chat.id, sender: "customer", text: m.text, tag: null, checkResult: null, sentAt: now }).run();
    ctx.bus.publish({ type: "message.received", chatId: chat.id, from: "customer", text: m.text });

    const assigned = chat.agentId ? null : tryAssign(ctx.db, chat.id);
    if (assigned) ctx.bus.publish(assigned);
    const assignedTo = assigned?.type === "chat.assigned" ? assigned.agentId : chat.agentId;
    // Airis counts the reply, checks it for abuse and moves the scripted step on.
    await ctx.engine.onCustomerMessage(chat.id, m.text, m.id);
    // Every slot is busy: Airis tells the customer they are in the queue (once; the scheduler sends the one follow-up).
    if (assignedTo === null) await ctx.engine.exclusive(chat.id, () => keepWarmOnQueue(ctx, chat!.id));

    writeAudit(ctx.db, {
      actor: `channel:${channel}`,
      action: "webhook.message_received",
      target: chat.id,
      payload: { messageId: m.id, customerId: customer.id, phone: customer.phoneMasked, chatCreated: created, assignedTo, queued: assignedTo === null },
    });
    results.push({ messageId: m.id, chatId: chat.id, duplicate: false, assignedTo });
  }
  return { results, unknown };
}
