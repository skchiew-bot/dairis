import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import type { ChatTimingSettings } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { firstNameOf } from "../caira/index.js";
import { messagesOf } from "../chats/views.js";
import { readChatTiming } from "../chats/timing.js";
import { computeWait, formatCloseIn, reminderPlan, reminderTagPattern, type ReminderPlan } from "../chats/waiting.js";
import { channelRules } from "../chats/channels.js";
import type { AppContext } from "../context.js";
import { closeChat } from "./close.js";
import { postMessage } from "./messages.js";
import { patchState, stateOf } from "./state.js";

const AIRIS = "airis";
/** The closing message goes out with this tag before the normal close path runs. The wording is in reminders.yaml. */
export const CLOSED_TAG = "Airis to Customer · Chat Closed, No Response";

type ChatRow = typeof schema.chats.$inferSelect;
export type ReminderAction = { kind: "remind"; number: number } | { kind: "close" };

interface Situation {
  chat: ChatRow;
  timing: ChatTimingSettings;
  since: string;
  plan: ReminderPlan;
}

/** Assigned chats that have not ended, are waiting on the customer, with reminders on, on a channel that has them (not Email). Null for any other chat. */
function situationOf(ctx: AppContext, chatId: string): Situation | null {
  const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
  if (!chat || !chat.agentId || chat.section === "ended" || !channelRules(chat.channel).remindersAndAutoClose) return null;
  const timing = readChatTiming(ctx);
  if (!timing.remindersEnabled) return null;
  const state = stateOf(chat);
  const wait = computeWait(chat, messagesOf(ctx.db, chat.id), reminderTagPattern(ctx.scenarios.reminders.tag), state.waitSet);
  if (wait.waitingOn !== "customer" || !wait.waitingSince) return null;
  return { chat, timing, since: wait.waitingSince, plan: reminderPlan(timing, state.quiet, wait.waitingSince, state.reminders) };
}

/** What is due for this chat at `now`: the next reminder, or the auto-close. One action at a time. */
export function dueAction(ctx: AppContext, chatId: string, now: Date): ReminderAction | null {
  const s = situationOf(ctx, chatId);
  if (!s) return null;
  if (s.plan.nextAt && now.getTime() >= Date.parse(s.plan.nextAt)) return { kind: "remind", number: s.plan.sent + 1 };
  if (!s.plan.nextAt && s.plan.closesAt && now.getTime() >= Date.parse(s.plan.closesAt)) return { kind: "close" };
  return null;
}

/** Sends reminder N for the chat. Call under the chat's lock; it checks again that the reminder is still due. */
export function sendReminder(ctx: AppContext, chatId: string, now: Date): boolean {
  const s = situationOf(ctx, chatId);
  const action = dueAction(ctx, chatId, now);
  if (!s || action?.kind !== "remind") return false;
  const { number } = action;
  const { of } = s.plan;
  const words = ctx.scenarios.reminders;
  const agent = ctx.db.select().from(schema.agents).where(eq(schema.agents.id, s.chat.agentId!)).get();
  const closeIn = formatCloseIn(s.timing.closeAfterFinalMin * s.plan.minuteMs);
  const text = number < of ? words.regular[Math.min(number - 1, words.regular.length - 1)] : words.final.replaceAll("{closeIn}", closeIn);
  const tag = words.tag.replaceAll("{number}", String(number)).replaceAll("{of}", String(of)).replaceAll("{agent}", firstNameOf(agent?.name ?? "").split(/\s+/)[0] || "your agent");
  // The count is stored first, so a refetch triggered by the message already sees it. The silence clock is not touched.
  const closesAt = number >= of ? new Date(now.getTime() + s.timing.closeAfterFinalMin * s.plan.minuteMs).toISOString() : null;
  patchState(ctx.db, chatId, { reminders: { since: s.since, sent: number, closesAt } });
  postMessage(ctx, chatId, "airis", text, tag);
  ctx.bus.publish({ type: "chat.reminder_sent", chatId, number, of });
  writeAudit(ctx.db, { actor: AIRIS, action: "chat.reminder_sent", target: chatId, payload: { number, of, agentId: s.chat.agentId, quiet: stateOf(s.chat).quiet } });
  return true;
}

/** Closes the chat with reason no_response as Airis: closing message, then the normal close path. Call under the chat's lock. */
export async function autoClose(ctx: AppContext, chatId: string, now: Date): Promise<boolean> {
  const s = situationOf(ctx, chatId);
  if (!s || dueAction(ctx, chatId, now)?.kind !== "close") return false;
  postMessage(ctx, chatId, "airis", ctx.scenarios.reminders.closed, CLOSED_TAG);
  const out = await closeChat(ctx, chatId, "no_response", AIRIS, "no_response");
  writeAudit(ctx.db, { actor: AIRIS, action: "chat.closed_no_response", target: chatId, payload: { remindersSent: s.plan.sent, of: s.plan.of, ticketId: out.ticketId || null, linkedTicket: out.linkedTicket, surveyId: out.survey.surveyId, surveyStatus: out.survey.status, assignedChatIds: out.assignedChatIds } });
  return true;
}
