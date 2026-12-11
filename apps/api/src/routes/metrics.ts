import type { FastifyInstance } from "fastify";
import { ArticulatorQuality, CoverageMetrics, ImprovementsMetrics, MetricsQuery, RoutingMetrics, SpendMetrics, SpendQuery } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { articulatorQuality } from "../articulator/quality.js";
import { sessionWorld } from "../live/world.js";
import { coverageMetrics, improvementsMetrics, routingMetrics, spendMetrics } from "../quality/metrics.js";
import { liveCoverage, liveImprovements, liveRouting, liveSpend } from "../quality/live.js";

/**
 * GET /v1/metrics/coverage, /spend, /routing, /improvements. Read only; always recomputed.
 * Each serves the session's world: the Simulator from the database and metrics.yaml, Live from Live rows only (measured; docs/live-ewallet.md "Quality and ROI").
 */
export async function metricsRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/metrics/coverage", async (req) => {
    const { month } = parseInput(MetricsQuery, req.query, "query");
    return sessionWorld(ctx, req) === "ewallet" ? liveCoverage(ctx, month) : CoverageMetrics.parse(coverageMetrics(ctx, month));
  });
  app.get("/v1/metrics/spend", async (req) => {
    const q = parseInput(SpendQuery, req.query, "query");
    return sessionWorld(ctx, req) === "ewallet" ? liveSpend(ctx, q.month) : SpendMetrics.parse(spendMetrics(ctx, q));
  });
  app.get("/v1/metrics/routing", async (req) => {
    const { month } = parseInput(MetricsQuery, req.query, "query");
    return sessionWorld(ctx, req) === "ewallet" ? liveRouting(ctx, month) : RoutingMetrics.parse(routingMetrics(ctx, month));
  });
  app.get("/v1/metrics/improvements", async (req) => {
    const { month } = parseInput(MetricsQuery, req.query, "query");
    return sessionWorld(ctx, req) === "ewallet" ? liveImprovements(month) : ImprovementsMetrics.parse(improvementsMetrics(ctx, month));
  });
  /** GET /v1/quality/articulator: today's Articulator AI counts, from audit_events, for the session's world. */
  app.get("/v1/quality/articulator", async (req) => ArticulatorQuality.parse(articulatorQuality(ctx, new Date(), sessionWorld(ctx, req))));
}
