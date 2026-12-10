import { isSimulator } from "../auth/simulatorKey.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema } from "@dairis/db";
import { CORRELATION_HEADER, CorrelationId, DemoChatView, DemoCustomerMessage, DemoCustomerMessageResponse, DemoEvents, DemoRun, DemoRunState, DemoScenarioSets } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { writeAudit } from "../audit/index.js";
import { signedIn, type Person } from "../gold/people.js";
import { requirePermission } from "../auth/permissions.js";
import { actorOf, sessionOf } from "../quality/format.js";
import { receiveCustomerMessage } from "../chats/receive.js";
import { demoRunState } from "../demo/run.js";
import { resetSimulatorWorld } from "../demo/reset.js";
import { demoEvents } from "../demo/events.js";
import { demoChatView } from "../demo/chatView.js";

/**
 * Demo Control Center (docs/behavioral-intelligence.md section 8). Every route: 401 without a session, 403 for a Live session (Simulator
 * only), 403 without demo.control, then 400 for invalid input. Nothing here reaches Live (e-wallet) rows.
 */
export async function demoRoutes(app: FastifyInstance, ctx: AppContext) {
  const demoControl = (req: FastifyRequest): Person => {
    signedIn(ctx, req);
    const session = sessionOf(ctx, req);
    if (session?.mode === "production" || session?.world === "ewallet") throw new HttpError(403, "The Demo Control Center works in Simulator mode only.");
    return requirePermission(ctx, req, "demo.control");
  };

  /** The correlation id of this request: the one the API set on the response, else the caller's when valid, else a new one. */
  const correlationOf = (req: FastifyRequest, reply: FastifyReply): string => {
    const set = reply.getHeader(CORRELATION_HEADER);
    if (typeof set === "string" && CorrelationId.safeParse(set).success) return set;
    const sent = req.headers[CORRELATION_HEADER];
    if (typeof sent === "string" && CorrelationId.safeParse(sent).success) return sent;
    const made = `demo-${randomUUID()}`;
    reply.header(CORRELATION_HEADER, made);
    return made;
  };

  /** GET /v1/demo/scenario-sets: the four sets from demo-sets.yaml, with each customer's masked name. */
  app.get("/v1/demo/scenario-sets", async (req) => {
    demoControl(req);
    const name = (id: string) => ctx.scenarios.chats.find((c) => c.id === id)?.customer.maskedName ?? id;
    return DemoScenarioSets.parse({
      sets: ctx.scenarios.demo.sets.map((s) => ({ id: s.id, title: s.title, description: s.description, scenarios: s.scenarios.map((e) => ({ scenarioId: e.scenarioId, customerName: name(e.scenarioId), channel: e.channel, story: e.story })), showcases: s.showcases, steps: s.steps })),
    });
  });

  /** GET /v1/demo/run: the running set and this run's chat ids and channels. The simulator reads it when it connects. */
  app.get("/v1/demo/run", async (req) => {
    // The chat simulator reads the run with its key, to play the set that was started. A person is judged as that person.
    if (sessionOf(ctx, req) || !isSimulator(ctx, req)) demoControl(req);
    return DemoRunState.parse(demoRunState(ctx));
  });

  /**
   * POST /v1/demo/run: resets the Simulator world (demo/reset.ts), records the set and publishes demo.run_started, which the simulator plays.
   * Audited demo.reset and demo.run_started. Start Set and Reset both use it.
   */
  app.post("/v1/demo/run", async (req) => {
    demoControl(req);
    const { setId } = parseInput(DemoRun, req.body);
    resetSimulatorWorld(ctx, actorOf(ctx, req), setId);
    return DemoRunState.parse(demoRunState(ctx));
  });

  /**
   * POST /v1/demo/customer-message: the presenter writes as the customer. The text goes through the same receive path as the chat's own
   * channel route (WhatsApp, Live Chat or Email). Audited demo.customer_message with the length only, never the text.
   */
  app.post("/v1/demo/customer-message", async (req, reply) => {
    demoControl(req);
    const body = parseInput(DemoCustomerMessage, req.body);
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, body.chatId)).get();
    if (!chat || chat.world !== "telco") throw new HttpError(404, `Chat ${body.chatId} not found`);
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    const customer = ctx.db.select().from(schema.customers).where(eq(schema.customers.id, chat.customerId)).get();
    if (!customer) throw new HttpError(409, "This chat has no customer to write as");
    const correlationId = correlationOf(req, reply);
    const messageId = `demo-${randomUUID()}`;
    const got = await receiveCustomerMessage(ctx, { channel: chat.channel, messageId, customer, text: body.text });
    writeAudit(ctx.db, { actor: actorOf(ctx, req), action: "demo.customer_message", target: got.chatId, payload: { chatId: got.chatId, channel: chat.channel, messageId, length: body.text.length, correlationId } });
    return DemoCustomerMessageResponse.parse({ chatId: got.chatId, messageId, channel: chat.channel, correlationId });
  });

  /** GET /v1/demo/events?after=<id>&limit=: the Simulator world's audit rows and AI calls since the run started, newest first. */
  app.get("/v1/demo/events", async (req) => {
    demoControl(req);
    const q = parseInput(z.object({ after: z.string().min(1).max(120).optional(), limit: z.coerce.number().int().min(1).max(500).default(150) }), req.query, "query");
    return DemoEvents.parse(demoEvents(ctx, q));
  });

  /** GET /v1/demo/chats/:id: the customer view and conversation state of one Simulator chat. */
  app.get<{ Params: { id: string } }>("/v1/demo/chats/:id", async (req) => {
    demoControl(req);
    return DemoChatView.parse(demoChatView(ctx, req.params.id));
  });
}
