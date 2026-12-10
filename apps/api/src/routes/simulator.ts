import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { CustomerTurnRequest, CustomerTurnResponse, SurveyReplyRequest, SimulatorAnotherAccountResponse, SimulatorArticulatorTurn, SimulatorAuthoriseResponse, SimulatorEmailResponse, SimulatorInquiryTurn, SimulatorQuiet, SimulatorQuietResponse } from "@dairis/contracts";
import { PlayCustomerOut, type PlayCustomerInput } from "../ai/types.js";
import { freeTextOn } from "../ai/service.js";
import { writeAudit, redact } from "../audit/index.js";
import { recentTranscript } from "../airis/check.js";
import { scenarioOf } from "../airis/panel.js";
import { parseHandover } from "../airis/scripts.js";
import { patchState, stateOf } from "../airis/state.js";
import { randomUUID } from "node:crypto";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { actorOf, sessionOf } from "../quality/format.js";
import { liveCustomerTurn } from "../live/turn.js";
import { sessionWorld } from "../live/world.js";
import { liveSurveyReply } from "../live/surveyReply.js";
import { receiveCustomerMessage } from "../chats/receive.js";

/**
 * POST /v1/simulator/customer-turn: free-text mode only. The simulator asks what the customer says next and posts it
 * through the WhatsApp webhook like any other customer message. The model runs here, so the key never reaches the simulator.
 * The persona carries masked identifiers only. Identity answers stay tokens ("[answer: ...]") and need no model call.
 */
export async function simulatorRoutes(app: FastifyInstance, ctx: AppContext) {
  /**
   * The demo controls below act on Simulator chats only. A chat of the other world is 404, as on the chat routes: a Simulator session
   * (or a request with no session, which is served the Simulator world) never reads or changes a Live chat through them.
   */
  const chatInWorld = (req: Parameters<typeof sessionWorld>[1], id: string) => {
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get();
    if (!chat || chat.world !== sessionWorld(ctx, req)) throw new HttpError(404, `Chat ${id} not found`);
    return chat;
  };

  app.post("/v1/simulator/customer-turn", async (req) => {
    const { chatId } = parseInput(CustomerTurnRequest, req.body);
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();
    // Live (e-wallet) chats always use the model-played customer, whatever FREE_TEXT_MODE says.
    if (chat?.world === "ewallet") return liveCustomerTurn(ctx, chat);
    if (!freeTextOn(ctx.env)) throw new HttpError(409, "Free-text mode is off. Set FREE_TEXT_MODE=true to let the model play the customer.");
    if (!chat) throw new HttpError(404, `Chat ${chatId} not found`);
    if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    const sc = scenarioOf(ctx, chat);
    if (!sc) throw new HttpError(409, "This chat has no scenario persona");
    const state = stateOf(chat);

    let text: string;
    let source: "token" | "model";
    let route: string | null = null;
    if (state.verifyRequested && !chat.verified) {
      const tokens = sc.steps.flatMap((s) => s.customerReplies ?? []).filter((m) => m.from === "customer_token").map((m) => m.text);
      text = tokens[state.verifyPassed] ?? "[Answer: ok]";
      source = "token";
    } else {
      const handover = parseHandover(sc.handoverSummary);
      const input: PlayCustomerInput = {
        scenarioId: sc.id,
        step: chat.step,
        customerName: sc.customer.maskedName,
        phoneMasked: sc.customer.phoneMasked,
        nricMasked: sc.customer.nricMasked,
        intent: handover.intent,
        handoverSummary: sc.handoverSummary,
        journey: `${sc.journey.headline}. ${sc.journey.contacts.map((c) => `${c.date} ${c.channel}: ${c.summary}`).join(" | ")}`,
        repliesSoFar: state.replies,
        transcript: recentTranscript(ctx, chat.id),
      };
      const run = await ctx.ai.run("play_customer", input, PlayCustomerOut, { chatId: chat.id, actor: "simulator" });
      text = run.output.text;
      source = "model";
      route = run.route;
    }
    text = redact(text).trim().slice(0, 1000) || "Okay.";
    writeAudit(ctx.db, { actor: "simulator", action: "simulator.customer_turn", target: chat.id, payload: { source, route, length: text.length, step: chat.step } });
    return CustomerTurnResponse.parse({ text });
  });

  /** POST /v1/simulator/survey-reply: the Live customer's answer to Caira's survey email (Live surveys only). The simulator sends it by email to Mailpit. */
  app.post("/v1/simulator/survey-reply", async (req) => liveSurveyReply(ctx, parseInput(SurveyReplyRequest, req.body).surveyId));

  /**
   * POST /v1/simulator/chats/:id/quiet: Customer Goes Quiet (a demo control). While quiet the simulator sends no replies for the chat,
   * and with demo speed on the reminders run fast. Simulator mode only: a Live Production session is refused.
   */
  app.post<{ Params: { id: string } }>("/v1/simulator/chats/:id/quiet", async (req) => {
    const { quiet } = parseInput(SimulatorQuiet, req.body);
    const session = sessionOf(ctx, req);
    if (session?.mode === "production" || (!session && ctx.env.LIVE_PRODUCTION_ENABLED === "true")) throw new HttpError(403, "Customer Goes Quiet is a demo control. Use Simulator mode.");
    const chat = chatInWorld(req, req.params.id);
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    const before = stateOf(chat).quiet;
    patchState(ctx.db, chat.id, { quiet });
    writeAudit(ctx.db, { actor: actorOf(ctx, req), action: "simulator.customer_quiet", target: chat.id, payload: { quiet, previous: before } });
    // Open Workbenches refetch the chat, and the simulator picks up a chat that may talk again.
    if (quiet !== before) ctx.bus.publish({ type: "airis.updated", chatId: chat.id });
    return SimulatorQuietResponse.parse({ chatId: chat.id, quiet });
  });
  /** Simulator mode only: a Live Production session (or a server with Live Production on and no session) is refused. */
  const simulatorOnly = (req: Parameters<typeof sessionOf>[1], what: string) => {
    const session = sessionOf(ctx, req);
    if (session?.mode === "production" || (!session && ctx.env.LIVE_PRODUCTION_ENABLED === "true")) throw new HttpError(403, `${what} is a demo control. Use Simulator mode.`);
  };

  /**
   * POST /v1/simulator/chats/:id/another-account: Customer Asks About Another Account (Demo). The simulated customer sends the scenario's
   * anotherAccount line on the chat's own channel, through the same receive path as every other customer message. Offline-safe: nothing leaves the API process.
   */
  app.post<{ Params: { id: string } }>("/v1/simulator/chats/:id/another-account", async (req) => {
    simulatorOnly(req, "Customer Asks About Another Account");
    const chat = chatInWorld(req, req.params.id);
    if (!chat.agentId) throw new HttpError(409, "This chat is still waiting for an agent");
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    const sc = scenarioOf(ctx, chat);
    if (!sc?.anotherAccount) throw new HttpError(409, "This customer has no other account to ask about");
    const customer = ctx.db.select().from(schema.customers).where(eq(schema.customers.id, chat.customerId)).get();
    if (!customer) throw new HttpError(409, "The simulated message was not accepted");
    const messageId = `sim-another-${chat.id}-${randomUUID()}`;
    await receiveCustomerMessage(ctx, { channel: chat.channel, messageId, customer, text: sc.anotherAccount.text });
    writeAudit(ctx.db, { actor: actorOf(ctx, req), action: "simulator.another_account", target: chat.id, payload: { messageId, length: sc.anotherAccount.text.length } });
    return SimulatorAnotherAccountResponse.parse({ chatId: chat.id, messageId });
  });

  /** GET /v1/simulator/chats/:id/inquiry-turn: what the simulated customer does next for an added inquiry. Tokens only; changes nothing. */
  app.get<{ Params: { id: string } }>("/v1/simulator/chats/:id/inquiry-turn", async (req) => {
    simulatorOnly(req, "The inquiry simulator");
    chatInWorld(req, req.params.id);
    return SimulatorInquiryTurn.parse(ctx.engine.inquiryTurn(req.params.id));
  });

  /** GET /v1/simulator/chats/:id/articulator-turn: whether the simulated customer is confused by the last agent message (Articulator AI). Changes nothing. */
  app.get<{ Params: { id: string } }>("/v1/simulator/chats/:id/articulator-turn", async (req) => {
    simulatorOnly(req, "The Articulator AI simulator");
    chatInWorld(req, req.params.id);
    return SimulatorArticulatorTurn.parse(ctx.engine.articulatorTurn(req.params.id));
  });

  /** POST /v1/simulator/chats/:id/inquiries/:number/authorise: the simulated account holder approves. Audited inquiry.authorisation_granted. */
  app.post<{ Params: { id: string; number: string } }>("/v1/simulator/chats/:id/inquiries/:number/authorise", async (req) => {
    simulatorOnly(req, "Account holder approval");
    const number = Number(req.params.number);
    if (!Number.isInteger(number)) throw new HttpError(400, "Invalid request. params.number: must be a whole number");
    chatInWorld(req, req.params.id);
    await ctx.engine.grantAuthorisation(req.params.id, number, "simulator");
    return SimulatorAuthoriseResponse.parse({ chatId: req.params.id, number, authorisation: "granted" });
  });

  /**
   * POST /v1/simulator/email: Customer Sends an Email (Demo), docs/agent-activity.md section 7. The on-demand email scenario never arrives
   * on its own; this asks the simulator (event simulator.email_requested) to send its first email to POST /v1/channels/email/inbound,
   * as the quiet control asks it to hold replies. Simulator mode only. 409 once that customer's email chat exists (reset to send it again).
   */
  app.post("/v1/simulator/email", async (req) => {
    simulatorOnly(req, "Customer Sends an Email");
    const sc = ctx.scenarios.chats.find((s) => s.arrival === "on_demand" && s.channel === "email");
    if (!sc) throw new HttpError(409, "There is no demo email to send");
    if (ctx.db.select({ id: schema.chats.id }).from(schema.chats).where(eq(schema.chats.scenarioId, sc.id)).get()) throw new HttpError(409, "The demo email has already arrived. Reset the demo to send it again.");
    writeAudit(ctx.db, { actor: actorOf(ctx, req), action: "simulator.email_requested", target: null, payload: { scenarioId: sc.id, channel: sc.channel } });
    ctx.bus.publish({ type: "simulator.email_requested", scenarioId: sc.id });
    return SimulatorEmailResponse.parse({ requested: true, scenarioId: sc.id });
  });
}
