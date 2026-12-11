import { and, eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { CustomerTurnResponse } from "@dairis/contracts";
import { PlayCustomerOut } from "../ai/types.js";
import { recentTranscript } from "../airis/check.js";
import { patchState, stateOf } from "../airis/state.js";
import { redact, writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { playCustomerInput } from "./arrivals.js";
import { findScenario, livePersonaOf } from "./world.js";

/** The most customer messages a Live chat gets, the opener included. After that the customer says thanks once and goes quiet. */
export const MAX_CUSTOMER_TURNS = 12;
const THANKS = "Thanks, that is all for now.";
const TOKEN = /^\[answer:/i;

/** Customer messages so far, identity answers left out. */
export function customerTurns(ctx: AppContext, chatId: string): number {
  return ctx.db
    .select({ t: schema.messages.text })
    .from(schema.messages)
    .where(and(eq(schema.messages.chatId, chatId), eq(schema.messages.sender, "customer")))
    .all()
    .filter((m) => !TOKEN.test(m.t.trim())).length;
}

/**
 * POST /v1/simulator/customer-turn for an e-wallet chat. Always on, whatever FREE_TEXT_MODE says. The persona input carries the masked identity only.
 * The answer also holds the phone number and name the simulator needs to post the line through the WhatsApp webhook, and the customer's reply pace.
 */
export async function liveCustomerTurn(ctx: AppContext, chat: typeof schema.chats.$inferSelect) {
  if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
  if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
  const sc = findScenario(ctx, chat);
  const persona = livePersonaOf(ctx, chat.scenarioId);
  if (!sc || !persona) throw new HttpError(409, "This chat has no scenario persona");
  const state = stateOf(chat);
  if (state.quiet) {
    // Customer Goes Quiet (Demo): the reply is owed, and Customer Replies Again (Demo) gives it (live/moreActions.ts).
    if (!state.liveQuietOwed) patchState(ctx.db, chat.id, { liveQuietOwed: true });
    throw new HttpError(409, "This customer has gone quiet");
  }
  const turns = customerTurns(ctx, chat.id);

  let text: string;
  let source: "token" | "model" | "closing";
  let route: string | null = null;
  if (state.verifyRequested && !chat.verified) {
    const tokens = sc.steps.flatMap((s) => s.customerReplies ?? []).filter((m) => m.from === "customer_token").map((m) => m.text);
    text = tokens[state.verifyPassed] ?? "[Answer: ok]";
    source = "token";
  } else if (turns > MAX_CUSTOMER_TURNS) {
    throw new HttpError(409, "This customer has gone quiet");
  } else if (turns === MAX_CUSTOMER_TURNS) {
    text = THANKS;
    source = "closing";
  } else {
    const input = playCustomerInput(ctx, persona, sc.customer, turns, recentTranscript(ctx, chat.id));
    const run = await ctx.ai.run("play_customer", { ...input, step: chat.step }, PlayCustomerOut, { chatId: chat.id, actor: "simulator" });
    text = run.output.text;
    source = "model";
    route = run.route;
  }
  text = redact(text).trim().slice(0, 1000) || "Okay.";
  writeAudit(ctx.db, { actor: "simulator", action: "simulator.customer_turn", target: chat.id, payload: { source, route, length: text.length, step: chat.step, world: "ewallet", turn: turns + 1 } });
  return CustomerTurnResponse.parse({ text, from: sc.customer.phoneFull.replace(/\D/g, ""), name: sc.customer.fullName, pace: state.livePace ?? "normal" });
}
