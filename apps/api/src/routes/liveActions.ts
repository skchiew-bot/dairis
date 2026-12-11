import type { FastifyInstance, FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { schema } from "@dairis/db";
import { LiveDemoDraft, LiveQuiet } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { liveDemoDraft, setLiveQuiet } from "../live/moreActions.js";
import { actorOf, sessionOf } from "../quality/format.js";

/**
 * More Chat Actions in Live (docs/live-ewallet.md, "More Chat Actions"). Live sessions only: a Simulator session keeps its own
 * /v1/simulator/chats/{id}/… controls and is refused here, and a chat of the other world is 404.
 */
export async function liveActionRoutes(app: FastifyInstance, ctx: AppContext) {
  const liveChat = (req: FastifyRequest, id: string) => {
    const session = sessionOf(ctx, req);
    if (!session) throw new HttpError(401, "Sign in to Live first.");
    if (session.world !== "ewallet") throw new HttpError(403, "This is a Live demo control. Simulator mode has its own More Chat Actions.");
    const chat = ctx.db.select().from(schema.chats).where(eq(schema.chats.id, id)).get();
    if (!chat || chat.world !== "ewallet") throw new HttpError(404, `Chat ${id} not found`);
    if (chat.section === "ended") throw new HttpError(409, "This chat has ended");
    return chat;
  };

  /** Customer Goes Quiet (Demo) / Customer Replies Again (Demo) for an AI customer. */
  app.post<{ Params: { id: string } }>("/v1/live/chats/:id/quiet", async (req) => {
    const { quiet } = parseInput(LiveQuiet, req.body);
    const chat = liveChat(req, req.params.id);
    return setLiveQuiet(app, ctx, chat, quiet, actorOf(ctx, req));
  });

  /** Agent Types a Technical Reply (Demo) / Agent Types an Incomplete Reply (Demo): the persona's draft for the reply box. */
  app.post<{ Params: { id: string } }>("/v1/live/chats/:id/demo-draft", async (req) => {
    const { kind } = parseInput(LiveDemoDraft, req.body);
    const chat = liveChat(req, req.params.id);
    return liveDemoDraft(ctx, chat, kind, actorOf(ctx, req));
  });
}
