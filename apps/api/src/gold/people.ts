import type { FastifyRequest } from "fastify";
import { asc, eq, sql } from "drizzle-orm";
import { schema } from "@dairis/db";
import { Permission, type World } from "@dairis/contracts";
import { HttpError, type AppContext } from "../context.js";
import { requireAllowedSession } from "../quality/format.js";
import { teamIn } from "./scope.js";

export interface Person {
  id: string;
  name: string;
  role: string;
  team: string;
  permissions: Permission[];
  /** The world of the session this person signed in to. Every Gold Case read and write serves this world only. */
  world: World;
}

type AgentRow = typeof schema.agents.$inferSelect;

function toPerson(a: AgentRow): Person {
  let raw: unknown = [];
  try {
    raw = JSON.parse(a.permissions);
  } catch {
    // an unreadable permission list grants nothing
  }
  const permissions = (Array.isArray(raw) ? raw : []).flatMap((p) => {
    const r = Permission.safeParse(p);
    return r.success ? [r.data] : [];
  });
  return { id: a.id, name: a.name, role: a.role, team: a.team, permissions, world: "telco" };
}

/** Everyone in seed order (the order of staff: in gold-cases.yaml, which is also the reviewer routing order). */
export const allPeople = (ctx: AppContext): Person[] => ctx.db.select().from(schema.agents).orderBy(asc(sql`rowid`)).all().map(toPerson);

export const personById = (ctx: AppContext, id: string): Person | undefined => {
  const a = ctx.db.select().from(schema.agents).where(eq(schema.agents.id, id)).get();
  return a ? toPerson(a) : undefined;
};

/** Display name ("Aisyah R."); the id itself for anyone who is not a seeded person. */
export const nameOf = (ctx: AppContext, id: string | null | undefined): string => (id ? (personById(ctx, id)?.name ?? id) : "");

/**
 * The signed-in person, in the session's world (Live: the ewallet world, with the Live team). 401 without a session; a production session is
 * refused while Live Production is off (existing Quality guard).
 */
export function signedIn(ctx: AppContext, req: FastifyRequest): Person {
  const s = requireAllowedSession(ctx, req);
  const person = s ? personById(ctx, s.agentId) : undefined;
  if (!person || !s) throw new HttpError(401, "Sign in first");
  const world: World = s.world ?? "telco";
  return { ...person, world, team: teamIn(ctx, world, person.team) };
}

export const canSubmit = (p: Person) => p.permissions.includes("gold_case.submit");
export const canReview = (p: Person) => p.permissions.includes("gold_case.review");

export function requireSubmit(p: Person) {
  if (!canSubmit(p)) throw new HttpError(403, "You do not have permission to submit Gold Cases");
}
export function requireReview(p: Person) {
  if (!canReview(p)) throw new HttpError(403, "You do not have permission to review Gold Cases");
}

/** The first person in seed order who can review and did not submit this version. 409 when nobody qualifies. */
export function reviewerFor(ctx: AppContext, submitterId: string): Person {
  const r = allPeople(ctx).find((p) => canReview(p) && p.id !== submitterId);
  if (!r) throw new HttpError(409, "No other authorised reviewer is available");
  return r;
}
