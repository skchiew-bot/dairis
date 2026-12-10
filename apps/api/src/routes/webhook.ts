import type { FastifyInstance } from "fastify";
import { WebhookResponse, WhatsAppWebhook } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { ingestMessages } from "../channels/ingest.js";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";

export async function webhookRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post("/v1/channels/whatsapp/webhook", async (req) => {
    const body = parseInput(WhatsAppWebhook, req.body);
    const messages = body.entry
      .flatMap((e) => e.changes.map((c) => c.value))
      .flatMap((value) => value.messages.map((m) => ({ id: m.id, from: m.from || value.contacts[0]?.wa_id || "", text: m.text.body })));
    const { results, unknown } = await ingestMessages(ctx, "whatsapp", messages);

    if (results.length === 0 && unknown.length > 0) {
      writeAudit(ctx.db, { actor: "channel:whatsapp", action: "webhook.unknown_customer", target: null, payload: { senders: unknown } });
      throw new HttpError(404, "No customer matches that WhatsApp number");
    }
    return WebhookResponse.parse({ accepted: results.filter((r) => !r.duplicate).length, results });
  });
}
