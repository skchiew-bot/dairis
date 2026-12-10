import type { FastifyInstance } from "fastify";
import { schema } from "@dairis/db";
import { EmailInbound, LiveChatWebhook, WebhookResponse, WhatsAppWebhook } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { digits } from "../chats/views.js";
import { maskedEmail, maskedPhone, receiveCustomerMessage, type Received } from "../chats/receive.js";

/**
 * The channel routes (docs/agent-activity.md section 7). Each matches the customer its own way, then hands every message to the one
 * shared receive function, so duplicates, assignment, the engine call and the audit are the same on every channel. The simulator plays
 * the WhatsApp Cloud API, the Live Chat widget and the mail gateway; nothing here connects to a real one.
 */
export async function webhookRoutes(app: FastifyInstance, ctx: AppContext) {
  const customers = () => ctx.db.select().from(schema.customers).all();
  const unknownCustomer = (channel: string, senders: string[], message: string): never => {
    writeAudit(ctx.db, { actor: `channel:${channel}`, action: "webhook.unknown_customer", target: null, payload: { senders } });
    throw new HttpError(404, message);
  };
  const response = (results: Received[]) => WebhookResponse.parse({ accepted: results.filter((r) => !r.duplicate).length, results });

  /** WhatsApp Cloud API webhook: matched by phone number. */
  app.post("/v1/channels/whatsapp/webhook", async (req) => {
    const body = parseInput(WhatsAppWebhook, req.body);
    const all = customers();
    const results: Received[] = [];
    const unknown: string[] = [];
    for (const value of body.entry.flatMap((e) => e.changes.map((c) => c.value))) {
      for (const m of value.messages) {
        const from = digits(m.from || value.contacts[0]?.wa_id || "");
        const customer = all.find((c) => digits(c.phoneFull) === from);
        if (!customer) {
          unknown.push(maskedPhone(from));
          continue;
        }
        results.push(await receiveCustomerMessage(ctx, { channel: "whatsapp", messageId: m.id, customer, text: m.text.body }));
      }
    }
    if (results.length === 0 && unknown.length > 0) unknownCustomer("whatsapp", unknown, "No customer matches that WhatsApp number");
    return response(results);
  });

  /** Live Chat widget: one message per call, matched by the phone number from the pre-chat form. */
  app.post("/v1/channels/live-chat/webhook", async (req) => {
    const body = parseInput(LiveChatWebhook, req.body);
    const from = digits(body.customer.phone);
    const customer = customers().find((c) => digits(c.phoneFull) === from);
    if (!customer) return unknownCustomer("live_chat", [maskedPhone(from)], "No customer matches that Live Chat phone number");
    return response([await receiveCustomerMessage(ctx, { channel: "live_chat", messageId: body.messageId, customer, text: body.text })]);
  });

  /** Mail gateway: one email per call, matched by the sender's address (customers.email). */
  app.post("/v1/channels/email/inbound", async (req) => {
    const body = parseInput(EmailInbound, req.body);
    const address = body.from.trim().toLowerCase();
    const customer = customers().find((c) => c.email?.trim().toLowerCase() === address);
    if (!customer) return unknownCustomer("email", [maskedEmail(address)], "No customer matches that email address");
    return response([await receiveCustomerMessage(ctx, { channel: "email", messageId: body.messageId, customer, text: body.text })]);
  });
}
