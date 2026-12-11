import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { WaBaseline, WaExportKind, WaInterventionList, WaInterventionQuery, WaLiveBaseline, WaLiveOverview, WaLiveReconciliation, WaLiveRoi, WaLlmCallList, WaLlmCallQuery, WaOverview, WaReconciliation, WaRoi, WaServiceMessageList, WaServiceMessageQuery } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { sessionWorld } from "../live/world.js";
import { actorOf } from "../quality/format.js";
import { baseline, exportCsv, interventionRows, llmCallRows, overview, PAGE_SIZE, reconciliation, roi, serviceMessageRows } from "../replies/cost.js";
import { liveBaseline, liveExportCsv, liveInterventionRows, liveLlmCallRows, liveOverview, liveReconciliation, liveRoi, liveServiceMessageRows } from "../replies/liveCost.js";

/**
 * WhatsApp Cost: overview, ROI, the locked baseline, reconciliation, the three logs and CSV exports (docs/reply-consolidation.md section 7).
 * Each route serves the session's world only. Simulator (telco): the simulated history plus this run's Kirana chats. Live (ewallet): measured
 * Live traffic only, with no baseline and no invoice (docs/live-ewallet.md "WhatsApp Cost").
 */
export async function whatsappCostRoutes(app: FastifyInstance, ctx: AppContext) {
  const isLive = (req: Parameters<typeof sessionWorld>[1]) => sessionWorld(ctx, req) === "ewallet";

  app.get("/v1/whatsapp-cost/overview", async (req) => {
    const { queue } = parseInput(z.object({ queue: z.string().min(1).optional() }), req.query, "query");
    return isLive(req) ? WaLiveOverview.parse(liveOverview(ctx, queue ?? null)) : WaOverview.parse(overview(ctx, queue ?? null));
  });

  app.get("/v1/whatsapp-cost/roi", async (req) => (isLive(req) ? WaLiveRoi.parse(liveRoi(ctx)) : WaRoi.parse(roi(ctx))));

  app.get("/v1/whatsapp-cost/baseline", async (req) => (isLive(req) ? WaLiveBaseline.parse(liveBaseline(ctx)) : WaBaseline.parse(baseline(ctx))));

  /** The baseline never changes: every PUT is refused and audited. Live has no baseline to change. */
  app.put("/v1/whatsapp-cost/baseline", async (req) => {
    if (isLive(req)) {
      writeAudit(ctx.db, { actor: actorOf(ctx, req), action: "whatsapp_cost.baseline_change_refused", target: "baseline", payload: { world: "ewallet", sha256: null } });
      throw new HttpError(409, "There is no baseline for Live");
    }
    writeAudit(ctx.db, { actor: actorOf(ctx, req), action: "whatsapp_cost.baseline_change_refused", target: "baseline", payload: { sha256: baseline(ctx).sha256 } });
    throw new HttpError(409, "The baseline is locked");
  });

  app.get("/v1/whatsapp-cost/reconciliation", async (req) => (isLive(req) ? WaLiveReconciliation.parse(liveReconciliation(ctx)) : WaReconciliation.parse(reconciliation(ctx))));

  app.get("/v1/whatsapp-cost/interventions", async (req) => {
    const q = parseInput(WaInterventionQuery, req.query, "query");
    const { total, items } = (isLive(req) ? liveInterventionRows : interventionRows)(ctx, q, q.page);
    return WaInterventionList.parse({ total, page: q.page, pageSize: PAGE_SIZE, items });
  });

  app.get("/v1/whatsapp-cost/llm-calls", async (req) => {
    const q = parseInput(WaLlmCallQuery, req.query, "query");
    const { total, items } = (isLive(req) ? liveLlmCallRows : llmCallRows)(ctx, q, q.page);
    return WaLlmCallList.parse({ total, page: q.page, pageSize: PAGE_SIZE, items });
  });

  app.get("/v1/whatsapp-cost/service-messages", async (req) => {
    const q = parseInput(WaServiceMessageQuery, req.query, "query");
    const { total, items } = (isLive(req) ? liveServiceMessageRows : serviceMessageRows)(ctx, q, q.page);
    return WaServiceMessageList.parse({ total, page: q.page, pageSize: PAGE_SIZE, items });
  });

  /** GET /v1/whatsapp-cost/export/{kind}.csv: same filters as the lists, all rows. Audited whatsapp_cost.exported (with the world in Live). */
  app.get<{ Params: { file: string } }>("/v1/whatsapp-cost/export/:file", async (req, reply) => {
    const m = /^(.+)\.csv$/.exec(req.params.file);
    const kind = WaExportKind.safeParse(m?.[1]);
    if (!kind.success) throw new HttpError(404, "Not found");
    const filters = Object.fromEntries(Object.entries(req.query as Record<string, unknown>).filter(([k, v]) => typeof v === "string" && k !== "page")) as Record<string, string>;
    const live = isLive(req);
    const { csv, rows } = (live ? liveExportCsv : exportCsv)(ctx, kind.data, filters);
    writeAudit(ctx.db, { actor: actorOf(ctx, req), action: "whatsapp_cost.exported", target: kind.data, payload: { kind: kind.data, rows, filters, ...(live ? { world: "ewallet" } : {}) } });
    const file = live ? `whatsapp-cost-live-${kind.data}.csv` : `whatsapp-cost-${kind.data}.csv`;
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${file}"`).send(csv);
  });
}
