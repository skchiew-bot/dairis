import { schema } from "@dairis/db";
import { dueAction, autoClose, sendReminder } from "../airis/reminders.js";
import type { AppContext } from "../context.js";
import { stateOf } from "../airis/state.js";
import { messagesOf } from "./views.js";
import { keepWarmFollowUp, keepWarmOnQueue } from "./keepWarm.js";
import { readChatTiming } from "./timing.js";
import { computeWait, reminderTagPattern, waitLevelFor } from "./waiting.js";
import { readPacingSettings } from "./pacingSettings.js";
import { assessStruggleChanges } from "../activity/service.js";
import { runAsSystem } from "../observability/correlation.js";

/** What the scheduler last announced for each chat, per app (the API process keeps it in memory; a restart only repeats an event). */
const announced = new WeakMap<AppContext, Map<string, string>>();

/**
 * One scheduler pass at `now`. Tests call it with explicit times; the server calls it every second (startScheduler).
 *  1. Publishes chat.waiting_changed for every chat whose waitingOn or waitLevel changed since the last pass.
 *  2. Sends the next reminder, or closes with no_response, for chats waiting on the customer (at most one action per chat per pass).
 * All state that matters (reminder count, close time, quiet flag) is in chats.state, so a restart loses nothing.
 * Each pass runs under its own sys- correlation id, so the audit rows and AI calls of one pass can be traced together.
 */
export function tick(ctx: AppContext, now: Date): Promise<void> {
  return runAsSystem(() => pass(ctx, now));
}

async function pass(ctx: AppContext, now: Date): Promise<void> {
  const timing = readChatTiming(ctx);
  const pacing = readPacingSettings(ctx);
  const reminderTag = reminderTagPattern(ctx.scenarios.reminders.tag);
  let seen = announced.get(ctx);
  if (!seen) announced.set(ctx, (seen = new Map()));

  for (const chat of ctx.db.select().from(schema.chats).all()) {
    const wait = computeWait(chat, messagesOf(ctx.db, chat.id), reminderTag, stateOf(chat).waitSet);
    const waitLevel = waitLevelFor(wait, now, timing, pacing);
    const key = `${wait.waitingOn}|${waitLevel}`;
    if ((seen.get(chat.id) ?? "null|null") !== key) {
      seen.set(chat.id, key);
      ctx.bus.publish({ type: "chat.waiting_changed", chatId: chat.id, waitingOn: wait.waitingOn, waitLevel });
    }
    // Reply consolidation: a held reply that is due goes out as one message (FR3 to FR6).
    if (chat.agentId && chat.section !== "ended" && chat.state.includes('"hold":{')) {
      try {
        await ctx.engine.deliverDue(chat.id, now);
      } catch (err) {
        console.error(`[scheduler] ${chat.id}: ${(err as Error).message}`);
      }
    }
    // Kept Warm: the first message to a waiting customer who has not had one (queued before a restart), then one follow-up.
    if (!chat.agentId && chat.section !== "ended") {
      try {
        await ctx.engine.exclusive(chat.id, () => keepWarmOnQueue(ctx, chat.id, now) || keepWarmFollowUp(ctx, chat.id, now));
      } catch (err) {
        console.error(`[scheduler] ${chat.id}: ${(err as Error).message}`);
      }
    }
    if (wait.waitingOn !== "customer" || !timing.remindersEnabled) continue;
    const due = dueAction(ctx, chat.id, now);
    if (!due) continue;
    try {
      if (due.kind === "remind") await ctx.engine.exclusive(chat.id, () => sendReminder(ctx, chat.id, now));
      else await ctx.engine.exclusive(chat.id, () => autoClose(ctx, chat.id, now));
    } catch (err) {
      console.error(`[scheduler] ${chat.id}: ${(err as Error).message}`);
    }
  }
  // Agent Activity (docs/agent-activity.md section 5): Airis re-assesses every open chat and records each struggle level change once.
  try {
    await assessStruggleChanges(ctx, now);
  } catch (err) {
    console.error(`[scheduler] struggle: ${(err as Error).message}`);
  }
}

/** Starts the one-second scheduler. Called from server.ts only. Returns a stop function. */
export function startScheduler(ctx: AppContext, everyMs = 1000): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick(ctx, new Date())
      .catch((err) => console.error(`[scheduler] ${(err as Error).message}`))
      .finally(() => (running = false));
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
