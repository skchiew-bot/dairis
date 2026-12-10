import type { FastifyInstance } from "fastify";
import { InteractionEffortDetail, MonitoringOverview } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { writeAudit } from "../audit/index.js";
import { signedIn } from "../gold/people.js";
import { sessionWorld } from "../live/world.js";
import { interactionDetail, monitoringOverview, monitoringReport } from "../activity/service.js";

/**
 * Agent Monitoring (docs/agent-activity.md section 8). 401 without a session. A Team Lead (monitoring.view_team) sees the team;
 * everyone else sees their own figures and chats. A session sees its own world only, as every other screen.
 */
export async function monitoringRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/monitoring/overview", async (req) => MonitoringOverview.parse(monitoringOverview(ctx, signedIn(ctx, req), sessionWorld(ctx, req))));

  app.get<{ Params: { id: string } }>("/v1/monitoring/chats/:id", async (req) => InteractionEffortDetail.parse(interactionDetail(ctx, signedIn(ctx, req), sessionWorld(ctx, req), req.params.id)));

  /** Download Report (CSV). Audited monitoring.report_downloaded with the scope and row count. */
  app.get("/v1/monitoring/report.csv", async (req, reply) => {
    const person = signedIn(ctx, req);
    const world = sessionWorld(ctx, req);
    const report = monitoringReport(ctx, person, world);
    writeAudit(ctx.db, { actor: person.id, action: "monitoring.report_downloaded", target: person.id, payload: { scope: report.scope, world, rows: report.rows } });
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${report.fileName}"`).send(report.csv);
  });
}
