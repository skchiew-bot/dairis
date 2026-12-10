import { createHash } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { schema } from "@dairis/db";
import type { InteractionChannel, MessageCheck } from "@dairis/contracts";
import { FALLBACK_OUTPUT } from "../ai/real.js";
import { MessageCheckOut } from "../ai/types.js";
import { redact } from "../audit/index.js";
import { caseFacts } from "./facts.js";
import type { AppContext } from "../context.js";
import { chatInput, chatMeta, consolidationOn, customerMessageCount } from "../replies/context.js";
import { parseHandover } from "./scripts.js";
import { scenarioOf } from "./panel.js";
import { patchState, stateOf } from "./state.js";

/** The last few messages of a chat, oldest first, with personal values redacted. Shared by the message check and the customer persona. */
export function recentTranscript(ctx: AppContext, chatId: string, limit = 8): Array<{ sender: "customer" | "agent" | "airis"; text: string }> {
  const rows = ctx.db.select().from(schema.messages).where(eq(schema.messages.chatId, chatId)).orderBy(asc(schema.messages.sentAt), sql`rowid`).all();
  return rows.slice(-limit).map((m) => ({ sender: m.sender as "customer" | "agent" | "airis", text: redact(m.text) }));
}

const MAX_CACHED_CHECKS = 20;

/**
 * Airis' check of an agent draft before it reaches the customer, through the AI provider (one metered call).
 * Blocked means an unconfirmed promise or unprofessional language; the rewrite comes from the scenario script on the Mock provider
 * for the scripted draft, and from the model for anything typed freely.
 * A real provider also gets the handover summary and recent transcript, so the check and the rewrite fit the conversation.
 *
 * With reply consolidation on for the chat's queue (docs/reply-consolidation.md section 5), the check is cached by the chat's analysis
 * version and a hash of the draft: a repeat is a cache hit (no model call, an ai_usage row with cache_hit and audit ai.cache_hit), and the
 * model gets { summary, last } instead of the transcript. With it off nothing here changes.
 */
export async function checkMessage(ctx: AppContext, chat: { id: string; scenarioId: string; step: number; state: string; channel: InteractionChannel }, text: string): Promise<z.infer<typeof MessageCheck> & Pick<MessageCheckOut, "criteria"> & { confidence: number; cacheHit: boolean; model: string }> {
  const sc = scenarioOf(ctx, chat);
  const base = { scenarioId: sc?.id ?? null, step: chat.step, text };
  const on = consolidationOn(ctx, chat);
  let key = "";
  if (on) {
    const version = stateOf(chat).analysis?.version ?? customerMessageCount(ctx, chat.id);
    key = `${version}:${createHash("sha1").update(text).digest("hex")}`;
    const hit = stateOf(chat).checkCache[key] as MessageCheckOut | undefined;
    if (hit) {
      ctx.ai.recordCacheHit("message_check", { ...chatMeta(ctx, chat), version });
      return { ...hit, confidence: 1, cacheHit: true, model: ctx.ai.modelFor(chat.id) };
    }
  }
  // The Mock provider's input (and so its token count and cost) stays exactly as it was when consolidation is off.
  // A real provider also gets the case facts, so response validation can judge accuracy (docs/behavioral-intelligence.md 5.6).
  const full = ctx.ai.providerFor(chat.id) === "mock" ? base : { ...base, intent: sc ? parseHandover(sc.handoverSummary).intent : null, customerName: sc?.customer.maskedName ?? null, transcript: recentTranscript(ctx, chat.id), facts: caseFacts(ctx, chat) };
  const input = on ? chatInput(ctx, chat, full) : full;
  let run;
  try {
    run = await ctx.ai.run("message_check", input, MessageCheckOut, chatMeta(ctx, chat));
  } catch {
    // A model client that throws (rather than giving a provider's own safe answer) gets that same safe answer here, so the rules still
    // validate the reply and the model's criteria show as not assessed. The failed call is already metered, with its error class only.
    return { ...MessageCheckOut.parse(FALLBACK_OUTPUT.message_check), confidence: 0, cacheHit: false, model: ctx.ai.modelFor(chat.id) };
  }
  if (on && run.confidence > 0) {
    const fresh = ctx.db.select({ state: schema.chats.state }).from(schema.chats).where(eq(schema.chats.id, chat.id)).get();
    const cache = { ...stateOf({ state: fresh?.state ?? "{}" }).checkCache, [key]: run.output };
    for (const k of Object.keys(cache).slice(0, Math.max(0, Object.keys(cache).length - MAX_CACHED_CHECKS))) delete cache[k];
    patchState(ctx.db, chat.id, { checkCache: cache });
  }
  return { ...run.output, confidence: run.confidence, cacheHit: false, model: run.model };
}
