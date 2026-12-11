import type { FastifyInstance } from "fastify";
import { GoldCaseContent, GoldCaseDetail, GoldCaseListQuery, GoldCaseRevision, GoldCaseSubmission, GoldPrefill, GoldPrefillQuery, GoldQueue, GoldSourceList, GoldSourceQuery, GoldTaxonomy, GoldWorldInfo, GoldWriteResponse, ReviewDecision, Withdraw } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { detail, listGold, mustGold, reviseGold, submitGold } from "../gold/goldCases.js";
import { requireReview, requireSubmit, signedIn } from "../gold/people.js";
import { decide, queue, withdraw } from "../gold/review.js";
import { listSources, prefill } from "../gold/sources.js";
import { taxonomyOf, teamsOf, worldInfo } from "../gold/scope.js";

/**
 * Gold Case Management: library, review queue, nomination sources, submit, revise, decide, withdraw. docs/gold-cases.md.
 * Every route serves the session's world (docs/live-ewallet.md, section Gold Cases): a Gold Case of the other world is 404.
 */
export async function goldCaseRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/gold-cases/world", async (req) => GoldWorldInfo.parse(worldInfo(ctx, signedIn(ctx, req).world)));

  app.get("/v1/gold-cases/taxonomy", async (req) => {
    const { world } = signedIn(ctx, req);
    return GoldTaxonomy.parse({ categories: taxonomyOf(ctx, world).map((c) => ({ id: c.id, label: c.label, scenarios: c.scenarios.map((s) => ({ id: s.id, label: s.label })) })), teams: teamsOf(ctx, world) });
  });

  app.get("/v1/gold-cases/sources", async (req) => {
    const { world } = signedIn(ctx, req);
    const q = parseInput(GoldSourceQuery, req.query, "query");
    return GoldSourceList.parse(listSources(ctx, q.sourceType, world));
  });

  app.get("/v1/gold-cases/prefill", async (req) => {
    const { world } = signedIn(ctx, req);
    const q = parseInput(GoldPrefillQuery, req.query, "query");
    return GoldPrefill.parse(prefill(ctx, q.sourceType, q.sourceRef, world));
  });

  app.get("/v1/gold-cases/queue", async (req) => GoldQueue.parse(queue(ctx, signedIn(ctx, req))));

  app.get("/v1/gold-cases", async (req) => {
    const { world } = signedIn(ctx, req);
    return listGold(ctx, parseInput(GoldCaseListQuery, req.query, "query"), world);
  });

  app.get<{ Params: { id: string } }>("/v1/gold-cases/:id", async (req) => {
    const { world } = signedIn(ctx, req);
    return GoldCaseDetail.parse(detail(ctx, mustGold(ctx, req.params.id, world)));
  });

  app.post("/v1/gold-cases", async (req, reply) => {
    const person = signedIn(ctx, req);
    requireSubmit(person);
    const body = parseInput(GoldCaseSubmission, req.body);
    return reply.status(201).send(GoldWriteResponse.parse(submitGold(ctx, person, body)));
  });

  app.post<{ Params: { id: string } }>("/v1/gold-cases/:id/revisions", async (req) => {
    const person = signedIn(ctx, req);
    requireSubmit(person);
    mustGold(ctx, req.params.id, person.world);
    const body = parseInput(GoldCaseRevision, req.body);
    return GoldWriteResponse.parse(reviseGold(ctx, person, req.params.id, GoldCaseContent.parse(body)));
  });

  app.post<{ Params: { id: string } }>("/v1/gold-cases/:id/decision", async (req) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    mustGold(ctx, req.params.id, person.world);
    const body = parseInput(ReviewDecision, req.body);
    return GoldWriteResponse.parse(decide(ctx, "gold_case", req.params.id, person, body).response);
  });

  app.post<{ Params: { id: string } }>("/v1/gold-cases/:id/withdraw", async (req) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    mustGold(ctx, req.params.id, person.world);
    const { reason } = parseInput(Withdraw, req.body);
    return GoldWriteResponse.parse(withdraw(ctx, "gold_case", req.params.id, person, reason));
  });
}
