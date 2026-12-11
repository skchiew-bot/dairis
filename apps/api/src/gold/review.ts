import { GoldQueue, type GoldWriteResponse, type ReviewDecision, type World } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { allGold, mustGold } from "./goldCases.js";
import { nameOf, type Person } from "./people.js";
import { allPlaybooks, mustPlaybook, suspendDependents } from "./playbooks.js";
import { patchVersion, pendingOf, refreshHeader, versionsOf, type Kind, type Ver } from "./store.js";
import { labels } from "./taxonomy.js";
import { worldTag } from "./scope.js";

const NAME: Record<Kind, string> = { gold_case: "Gold Case", playbook: "Playbook" };
/** 404 unless the item exists in this world. */
const load = (ctx: AppContext, kind: Kind, id: string, world: World) => {
  if (kind === "gold_case") return mustGold(ctx, id, world);
  return mustPlaybook(ctx, id, world);
};

/** GET /v1/gold-cases/queue: pending versions of Gold Cases and Playbooks in the person's world, oldest first. */
export function queue(ctx: AppContext, me: Person) {
  const world = me.world;
  const items: Array<ReturnType<typeof GoldQueue.parse>["items"][number]> = [];
  const push = (kind: Kind, id: string, v: Ver, sourceType: string | null) => {
    const c = v.content as { title: string; categoryId: string; scenarioId: string };
    items.push({ kind, id, version: v.version, title: c.title, ...labels(ctx, c.categoryId, c.scenarioId, world), sourceType: sourceType as never, submittedBy: nameOf(ctx, v.submittedBy), submittedAt: v.submittedAt, assignedReviewer: nameOf(ctx, v.assignedReviewer), assignedToMe: v.assignedReviewer === me.id, isRevision: v.version > 1 });
  };
  for (const g of allGold(ctx, world)) {
    const p = pendingOf(g.versions);
    if (p) push("gold_case", g.header.id, p, g.header.sourceType);
  }
  for (const b of allPlaybooks(ctx, world)) if (b.pending) push("playbook", b.header.id, b.pending, null);
  items.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.id.localeCompare(b.id));
  return GoldQueue.parse({ items });
}

/**
 * POST .../decision. Only the assigned reviewer may decide, and never the person who submitted the version (checked first, so it
 * holds even if routing changed). Approve makes the pending version live and supersedes the old one; return keeps the reason.
 */
export function decide(ctx: AppContext, kind: Kind, id: string, person: Person, body: ReviewDecision): { response: GoldWriteResponse; guidanceChanged: boolean } {
  const info = load(ctx, kind, id, person.world);
  const pending = pendingOf(info.versions);
  if (!pending) throw new HttpError(409, `Nothing is waiting for review on ${id}`);
  if (pending.submittedBy === person.id) throw new HttpError(403, "You submitted this. A different authorised reviewer must approve it.");
  if (pending.assignedReviewer !== person.id) throw new HttpError(403, `This is assigned to ${nameOf(ctx, pending.assignedReviewer)}. Only the assigned reviewer can decide it.`);
  const now = new Date().toISOString();
  const prefix = kind === "gold_case" ? "gold_case" : "playbook";
  let live = info.header.liveVersion;
  let action: string;
  if (body.decision === "approve") {
    const old = live != null ? versionsOf(ctx, kind, id).find((v) => v.version === live) : undefined;
    if (old) patchVersion(ctx, kind, old.id, { status: "superseded" });
    patchVersion(ctx, kind, pending.id, { status: "approved", decidedBy: person.id, decidedAt: now, decisionNote: body.note?.trim() || null });
    live = pending.version;
    action = "approved";
  } else {
    patchVersion(ctx, kind, pending.id, { status: "returned", decidedBy: person.id, decidedAt: now, decisionNote: body.reason });
    action = "returned";
  }
  const status = refreshHeader(ctx, kind, id, live);
  const auditId = writeAudit(ctx.db, { actor: person.id, action: `${prefix}.${action}`, target: id, payload: { version: pending.version, ...(body.decision === "approve" && info.header.liveVersion != null ? { supersededVersion: info.header.liveVersion } : {}), ...worldTag(person.world) } });
  if (body.decision === "approve") ctx.bus.publish({ type: "guidance.updated", kind, id, reason: "approved" });
  return { response: { id, kind, status, version: pending.version, assignedReviewer: null, auditId }, guidanceChanged: body.decision === "approve" };
}

/** POST .../withdraw: removes the live version from guidance at once. A Gold Case withdrawal suspends the approved playbooks that cite it. */
export function withdraw(ctx: AppContext, kind: Kind, id: string, person: Person, reason: string): GoldWriteResponse {
  const info = load(ctx, kind, id, person.world);
  const live = info.versions.find((v) => v.version === info.header.liveVersion);
  if (!live) throw new HttpError(409, `Only an approved ${NAME[kind]} can be withdrawn`);
  patchVersion(ctx, kind, live.id, { status: "withdrawn", decidedBy: person.id, decidedAt: new Date().toISOString(), decisionNote: reason });
  const status = refreshHeader(ctx, kind, id, null);
  const auditId = writeAudit(ctx.db, { actor: person.id, action: `${kind}.withdrawn`, target: id, payload: { version: live.version, ...worldTag(person.world) } });
  ctx.bus.publish({ type: "guidance.updated", kind, id, reason: "withdrawn" });
  if (kind === "gold_case") for (const pb of suspendDependents(ctx, person, id, person.world)) ctx.bus.publish({ type: "guidance.updated", kind: "playbook", id: pb, reason: "suspended" });
  return { id, kind, status, version: live.version, assignedReviewer: null, auditId };
}
