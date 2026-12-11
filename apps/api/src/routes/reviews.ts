import type { FastifyInstance } from "fastify";
import { QualityReviewQueue, ReviewListQuery, ReviewResponse, ReviewSubmission } from "@dairis/contracts";
import type { AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { sessionWorld } from "../live/world.js";
import { actorOf } from "../quality/format.js";
import { reviewQueue, submitReview } from "../quality/reviews.js";

/** GET /v1/reviews and POST /v1/reviews/:id (the evaluation id). Each world has its own queue; an evaluation of the other world is 404. */
export async function reviewRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/v1/reviews", async (req) => {
    const q = parseInput(ReviewListQuery, req.query, "query");
    return QualityReviewQueue.parse(reviewQueue(ctx, q.status, sessionWorld(ctx, req)));
  });

  app.post<{ Params: { id: string } }>("/v1/reviews/:id", async (req) => {
    const body = parseInput(ReviewSubmission, req.body);
    const actor = actorOf(ctx, req);
    return ReviewResponse.parse(submitReview(ctx, req.params.id, body, actor === "admin" ? "qa.lead" : actor, sessionWorld(ctx, req)));
  });
}
