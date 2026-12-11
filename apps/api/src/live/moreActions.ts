import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { LiveDemoDraftResponse, LiveQuietResponse, WebhookResponse, type LiveDemoDraftKind } from "@dairis/contracts";
import { patchState, stateOf } from "../airis/state.js";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { liveCustomerTurn } from "./turn.js";
import { livePersonaOf } from "./world.js";

/**
 * More Chat Actions in Live (docs/live-ewallet.md, "More Chat Actions"). Presenter controls for an AI customer:
 * Customer Goes Quiet / Customer Replies Again, and the technical and incomplete reply drafts from live-ewallet.yaml.
 * The Simulator's controls (routes/simulator.ts) are unchanged and stay Simulator-only.
 */

type ChatRow = typeof schema.chats.$inferSelect;
const TOKEN = /^\[answer:/i;

/** The WhatsApp webhook payload for a Live customer (the same shape the simulator posts). */
const livePayload = (from: string, name: string, id: string, text: string) => ({
  entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name } }], messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text" as const, text: { body: text } }] } }] }],
});

/**
 * The customer answers what was left unanswered while quiet: the same customer turn the simulator asks for (live/turn.ts, the model or the
 * Mock's mockLines), posted through the WhatsApp webhook so the emotion, abuse checks and audit run as usual. Identity answers come one token
 * at a time, as from the simulator. Any failure leaves the chat as it is: the customer answers the agent's next message instead.
 */
async function replyNow(app: FastifyInstance, ctx: AppContext, chatId: string): Promise<boolean> {
  let replied = false;
  for (let i = 0; i < 3; i++) {
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
    if (!chat) return replied;
    let turn: Awaited<ReturnType<typeof liveCustomerTurn>>;
    try {
      turn = await liveCustomerTurn(ctx, chat);
    } catch {
      return replied;
    }
    if (!turn.from || !turn.name) return replied;
    const res = await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: livePayload(turn.from, turn.name, `sim-live-${chatId}-resume-${randomUUID()}`, turn.text) });
    if (res.statusCode !== 200) return replied;
    WebhookResponse.parse(res.json());
    replied = true;
    if (!TOKEN.test(turn.text.trim())) return true;
  }
  return replied;
}

/**
 * POST /v1/live/chats/{id}/quiet. Quiet: the AI customer stops replying (live/turn.ts answers 409) and stops chasing (live/chase.ts), and the
 * chat reminders run as in the Simulator. Replies Again: quiet ends, and when the customer was asked to reply while quiet, they reply now.
 * Audited live.customer_quiet { quiet, previous, replied }.
 */
export async function setLiveQuiet(app: FastifyInstance, ctx: AppContext, chat: ChatRow, quiet: boolean, actor: string): Promise<LiveQuietResponse> {
  const before = stateOf(chat);
  patchState(ctx.db, chat.id, quiet ? { quiet: true } : { quiet: false, liveQuietOwed: false });
  // Open Workbenches refetch the chat (the menu reads customerQuiet).
  if (quiet !== before.quiet) ctx.bus.publish({ type: "airis.updated", chatId: chat.id });
  const replied = !quiet && before.quiet && !!before.liveQuietOwed && !!chat.agentId ? await replyNow(app, ctx, chat.id) : false;
  writeAudit(ctx.db, { actor, action: "live.customer_quiet", target: chat.id, payload: { quiet, previous: before.quiet, replied } });
  return LiveQuietResponse.parse({ chatId: chat.id, quiet, replied });
}

/** POST /v1/live/chats/{id}/demo-draft: the persona's technical draft, or its No Next Step demoDraft (the incomplete reply). Audited live.demo_draft. */
export function liveDemoDraft(ctx: AppContext, chat: ChatRow, kind: LiveDemoDraftKind, actor: string): LiveDemoDraftResponse {
  if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
  const persona = livePersonaOf(ctx, chat.scenarioId);
  if (!persona) throw new HttpError(409, "This chat has no scenario persona");
  const text = kind === "technical" ? persona.technicalDraft : persona.nextStep.demoDraft;
  writeAudit(ctx.db, { actor, action: "live.demo_draft", target: chat.id, payload: { kind, persona: persona.id, length: text.length } });
  return LiveDemoDraftResponse.parse({ chatId: chat.id, kind, text });
}
