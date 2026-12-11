import type { FastifyInstance } from "fastify";
import { PlaybookDetail, PlaybookDraftRequest, PlaybookDraftResponse, PlaybookListQuery, PlaybookSubmission, ReviewDecision, StpFlag, Withdraw, GoldWriteResponse } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { requireReview, signedIn } from "../gold/people.js";
import { detail, draftPlaybook, flagStp, listPlaybooks, mustPlaybook, revisePlaybook, submitPlaybook } from "../gold/playbooks.js";
import { decide, withdraw } from "../gold/review.js";

/** Gold Case Playbooks: library, Airis draft, submit, revise, decide, withdraw, STP flag, in the session's world. Agent guidance only: nothing here authorises automation. */
export async function playbookRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/playbooks", async (req) => {
    const { world } = signedIn(ctx, req);
    return listPlaybooks(ctx, parseInput(PlaybookListQuery, req.query, "query"), world);
  });

  app.get<{ Params: { id: string } }>("/v1/playbooks/:id", async (req) => {
    const { world } = signedIn(ctx, req);
    return PlaybookDetail.parse(detail(ctx, mustPlaybook(ctx, req.params.id, world)));
  });

  app.post("/v1/playbooks/draft", async (req) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    const body = parseInput(PlaybookDraftRequest, req.body);
    return PlaybookDraftResponse.parse(await draftPlaybook(ctx, person, body));
  });

  app.post("/v1/playbooks", async (req, reply) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    const body = parseInput(PlaybookSubmission, req.body);
    return reply.status(201).send(GoldWriteResponse.parse(submitPlaybook(ctx, person, body)));
  });

  app.post<{ Params: { id: string } }>("/v1/playbooks/:id/revisions", async (req) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    mustPlaybook(ctx, req.params.id, person.world);
    const body = parseInput(PlaybookSubmission, req.body);
    return GoldWriteResponse.parse(revisePlaybook(ctx, person, req.params.id, body));
  });

  app.post<{ Params: { id: string } }>("/v1/playbooks/:id/decision", async (req) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    mustPlaybook(ctx, req.params.id, person.world);
    const body = parseInput(ReviewDecision, req.body);
    return GoldWriteResponse.parse(decide(ctx, "playbook", req.params.id, person, body).response);
  });

  app.post<{ Params: { id: string } }>("/v1/playbooks/:id/withdraw", async (req) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    mustPlaybook(ctx, req.params.id, person.world);
    const { reason } = parseInput(Withdraw, req.body);
    return GoldWriteResponse.parse(withdraw(ctx, "playbook", req.params.id, person, reason));
  });

  app.post<{ Params: { id: string } }>("/v1/playbooks/:id/stp", async (req) => {
    const person = signedIn(ctx, req);
    requireReview(person);
    mustPlaybook(ctx, req.params.id, person.world);
    const body = parseInput(StpFlag, req.body);
    const out = flagStp(ctx, person, req.params.id, body);
    ctx.bus.publish({ type: "guidance.updated", kind: "playbook", id: req.params.id, reason: out.reason });
    return GoldWriteResponse.parse(out.response);
  });
}
