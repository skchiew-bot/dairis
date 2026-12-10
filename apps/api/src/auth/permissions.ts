import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Permission } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { signedIn, type Person } from "../gold/people.js";

/**
 * Role-based access (docs/behavioral-intelligence.md section 10).
 *
 * requirePermission is the one check for a permission: 401 without a session, 403 (sentence case, audited access.denied) when the
 * signed-in person lacks it, else the person, whose id is the actor for the route's audit rows.
 *
 * EVERY SETTINGS ROUTE THAT CHANGES A VALUE (PUT, POST, PATCH or DELETE under /v1/settings) MUST CALL
 * requirePermission(ctx, req, "settings.manage") before it changes anything. guardSettingsRoutes also enforces it for every such
 * route as a safety net, but the route should still call it: it gives the actor.
 */

const DENIED: Record<Permission, string> = {
  "settings.manage": "Only a Team Lead can change settings",
  "monitoring.view_team": "Only a Team Lead can view the team's activity",
  "demo.control": "Only a presenter can use the Demo Control Center",
  "gold_case.submit": "You do not have permission to submit Gold Cases",
  "gold_case.review": "You do not have permission to review Gold Cases",
};

export const hasPermission = (person: Pick<Person, "permissions">, permission: Permission) => person.permissions.includes(permission);

/** The signed-in person when they hold the permission. 401 without a session, 403 without the permission. message overrides the 403 text. */
export function requirePermission(ctx: AppContext, req: FastifyRequest, permission: Permission, message?: string): Person {
  const person = signedIn(ctx, req);
  if (hasPermission(person, permission)) return person;
  writeAudit(ctx.db, { actor: person.id, action: "access.denied", target: null, payload: { permission, method: req.method, route: req.routeOptions?.url ?? null } });
  throw new HttpError(403, message ?? DENIED[permission]);
}

const SETTINGS_PREFIX = "/v1/settings";
const CHANGES = new Set(["PUT", "POST", "PATCH", "DELETE"]);

const guarded = new WeakMap<AppContext, Array<{ method: string; url: string }>>();

/** The settings routes the safety net guards (method and pattern), so a test can try every one of them. */
export const guardedSettingsRoutes = (ctx: AppContext) => [...(guarded.get(ctx) ?? [])];

/**
 * Safety net: every route under /v1/settings that changes a value needs settings.manage, including routes added later by other modules.
 * Registered on the root instance before any route plugin (onRoute only sees routes added after it).
 */
export function guardSettingsRoutes(app: FastifyInstance, ctx: AppContext) {
  const list: Array<{ method: string; url: string }> = [];
  guarded.set(ctx, list);
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (!route.url.startsWith(SETTINGS_PREFIX) || !methods.some((m) => CHANGES.has(String(m).toUpperCase()))) return;
    for (const m of methods) if (CHANGES.has(String(m).toUpperCase())) list.push({ method: String(m).toUpperCase(), url: route.url });
    const guard = async (req: FastifyRequest) => {
      if (CHANGES.has(req.method)) requirePermission(ctx, req, "settings.manage");
    };
    const existing = route.preHandler ? (Array.isArray(route.preHandler) ? route.preHandler : [route.preHandler]) : [];
    route.preHandler = [guard, ...existing];
  });
}
