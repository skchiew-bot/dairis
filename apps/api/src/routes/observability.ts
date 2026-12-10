import type { FastifyInstance } from "fastify";
import { CorrelationId } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { signedIn } from "../gold/people.js";
import { sessionWorld } from "../live/world.js";
import { apiHealthReport, traceOf } from "../observability/report.js";

/**
 * Observability (docs/behavioral-intelligence.md section 10). Both routes need a signed-in session and keep to its world.
 * They only read: the window of requests is in memory and the rows are audit_events and ai_usage.
 */
export async function observabilityRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/observability/api", async (req) => {
    signedIn(ctx, req);
    return apiHealthReport(ctx, sessionWorld(ctx, req));
  });

  app.get<{ Params: { correlationId: string } }>("/v1/observability/trace/:correlationId", async (req) => {
    signedIn(ctx, req);
    const id = req.params.correlationId;
    if (!CorrelationId.safeParse(id).success) throw new HttpError(400, "Invalid request. params.correlationId: not a correlation id");
    return traceOf(ctx, id, sessionWorld(ctx, req));
  });
}
