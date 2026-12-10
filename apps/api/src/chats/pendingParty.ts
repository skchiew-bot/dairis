import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { detectPendingParty, type PendingPartyMatch } from "@dairis/scenarios";
import { writeAudit } from "../audit/index.js";
import type { AppContext } from "../context.js";
import { patchState, stateOf } from "../airis/state.js";
import { readPacingSettings } from "./pacingSettings.js";
import { readChatTiming } from "./timing.js";
import { AIRIS_SETTER, computeWait, reminderTagPattern, waitLevelFor } from "./waiting.js";
import { messagesOf } from "./views.js";

/**
 * Pending party detection (docs/behavioral-intelligence.md 5.4). When an agent message is delivered and it holds a phrase from
 * pending-party.yaml, Airis sets the waiting switch to internal or external with the phrase's note, from that message's time.
 * Internal and external waits get no reminders and are never auto-closed (only a wait on the customer has them), and the next
 * customer or agent message ends them, as for the hand-set switch. Call under the chat's lock.
 */
export function onAgentMessageDelivered(ctx: AppContext, chatId: string, message: { id: string; text: string; sentAt: string }, now: Date = new Date()): PendingPartyMatch | null {
  const found = detectPendingParty(ctx.scenarios.pendingParty, message.text);
  if (!found) return null;
  const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  if (!chat || !chat.agentId || chat.section === "ended") return null;
  // From the message's own time: the switch applies until a later customer or agent message, so the wait starts with this reply.
  patchState(ctx.db, chatId, { waitSet: { on: found.party, at: message.sentAt, by: AIRIS_SETTER, note: found.note } });
  writeAudit(ctx.db, { actor: AIRIS_SETTER, action: "chat.pending_party_detected", target: chatId, payload: { party: found.party, phrase: found.phrase, note: found.note, messageId: message.id } });
  const fresh = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get()!;
  const wait = computeWait(fresh, messagesOf(ctx.db, chatId), reminderTagPattern(ctx.scenarios.reminders.tag), stateOf(fresh).waitSet);
  ctx.bus.publish({ type: "chat.waiting_changed", chatId, waitingOn: wait.waitingOn, waitLevel: waitLevelFor(wait, now, readChatTiming(ctx), readPacingSettings(ctx)) });
  return found;
}

/** The note for a dependency the agent set by hand: their own words when given, else the party's default note from pending-party.yaml. */
export const dependencyNote = (ctx: AppContext, party: "internal" | "external", note?: string | null) => (note?.trim() ? note.trim() : ctx.scenarios.pendingParty[party].defaultNote);
