import type { FastifyInstance } from "fastify";
import { DemoSignIn, DemoUsers, LiveSignIn, LiveSwitchUser, Session, SessionStatus, SignOutResponse } from "@dairis/contracts";
import { writeAudit } from "../audit/index.js";
import { HttpError, type AppContext } from "../context.js";
import { parseInput } from "../http.js";
import { SESSION_COOKIE, tokenOf } from "../auth/sessions.js";
import { allPeople, personById } from "../gold/people.js";
import { sameText, verifyPassword } from "../auth/livePassword.js";

const DEFAULT_AGENT = "chiew";
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Signs in as a seeded demo person (default chiew). Live Production stays closed: 403 before anything else. */
  app.post("/v1/auth/demo", async (req, reply) => {
    const body = parseInput(DemoSignIn, req.body);
    const agentId = body.agentId ?? DEFAULT_AGENT;
    // Live is entered only through POST /v1/auth/live.
    if (body.mode === "production") {
      writeAudit(ctx.db, { actor: "anonymous", action: "auth.demo_denied", target: agentId, payload: { mode: body.mode } });
      throw new HttpError(403, "Use the Live sign-in.");
    }
    const person = personById(ctx, agentId);
    if (!person) throw new HttpError(404, body.agentId ? `Demo user ${agentId} not found` : "Demo agent not found");
    const s = ctx.sessions.create(person.id, body.mode);
    writeAudit(ctx.db, { actor: person.id, action: "auth.demo_signed_in", target: person.id, payload: { mode: body.mode, agentId: person.id } });
    reply.header("set-cookie", `${SESSION_COOKIE}=${s.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${8 * 3600}`);
    return Session.parse({ token: s.token, agentId: person.id, agentName: person.name, mode: s.mode, world: s.world, expiresAt: new Date(s.expiresAt).toISOString(), role: person.role, team: person.team, permissions: person.permissions });
  });

  const failures: number[] = [];

  /**
   * Live sign-in (docs/live-ewallet.md section 1). The username and password are checked against LIVE_USERNAME and the scrypt LIVE_PASSWORD_HASH
   * with constant-time comparisons. The password is never audited, logged or returned. 5 failures in 10 minutes lock sign-in for a few minutes (429).
   */
  app.post("/v1/auth/live", async (req, reply) => {
    const { username, password } = parseInput(LiveSignIn, req.body);
    const deny = (reason: string, extra: Record<string, unknown> = {}) => writeAudit(ctx.db, { actor: "anonymous", action: "auth.live_denied", target: null, payload: { reason, ...extra } });
    if (ctx.env.LIVE_PRODUCTION_ENABLED !== "true") {
      deny("disabled");
      throw new HttpError(403, "Live Production is not enabled. Use Simulator mode.");
    }
    if (!ctx.env.LIVE_USERNAME || !ctx.env.LIVE_PASSWORD_HASH) {
      deny("not_set_up");
      throw new HttpError(403, "Live sign-in is not set up yet.");
    }
    const now = Date.now();
    while (failures.length && failures[0] < now - FAILURE_WINDOW_MS) failures.shift();
    if (failures.length >= MAX_FAILURES) {
      deny("rate_limited");
      throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
    }
    // Both checks always run, so the time taken does not say which one was wrong.
    const userOk = sameText(username, ctx.env.LIVE_USERNAME);
    const passOk = verifyPassword(password, ctx.env.LIVE_PASSWORD_HASH);
    if (!userOk || !passOk) {
      failures.push(now);
      deny("bad_credentials", { username: username.slice(0, 64) });
      throw new HttpError(401, "That username or password is not right.");
    }
    failures.length = 0;
    const person = personById(ctx, ctx.env.LIVE_AGENT_ID?.trim() || DEFAULT_AGENT);
    if (!person) throw new HttpError(404, "Demo agent not found");
    const s = ctx.sessions.create(person.id, "production", "ewallet");
    writeAudit(ctx.db, { actor: person.id, action: "auth.live_signed_in", target: person.id, payload: { username: username.slice(0, 64), agentId: person.id } });
    reply.header("set-cookie", `${SESSION_COOKIE}=${s.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${8 * 3600}`);
    return Session.parse({ token: s.token, agentId: person.id, agentName: person.name, mode: s.mode, world: s.world, expiresAt: new Date(s.expiresAt).toISOString(), role: person.role, team: ctx.scenarios.live.brand.team, permissions: person.permissions });
  });

  /** Whether this browser's session is still known (the web app asks when its event stream keeps failing). Reads nothing else, so no audit row. */
  app.get("/v1/auth/session", async (req) => SessionStatus.parse({ active: !!ctx.sessions.get(tokenOf(req)) }));

  /** Sign Out: ends the session and clears the cookie. Audited when a session ended. */
  app.post("/v1/auth/sign-out", async (req, reply) => {
    const ended = ctx.sessions.delete(tokenOf(req));
    if (ended) writeAudit(ctx.db, { actor: ended.agentId, action: "auth.signed_out", target: ended.agentId, payload: { mode: ended.mode, world: ended.world } });
    reply.header("set-cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return SignOutResponse.parse({ ok: true });
  });

  /**
   * Live: Switch Demo User inside the Live world, so a second authorised person can review a Live Gold Case (two-person rule).
   * Needs a Live session (401 otherwise). The new session is Live too, as a Simulator switch keeps the old session. Audited auth.live_switched. No password is asked again:
   * the Live sign-in already passed, and every person here is a fictional demo person.
   */
  app.post("/v1/auth/live/switch", async (req, reply) => {
    const { agentId } = parseInput(LiveSwitchUser, req.body);
    const token = tokenOf(req);
    const current = ctx.sessions.get(token);
    if (!current || current.world !== "ewallet") throw new HttpError(401, "Sign in to Live first");
    if (ctx.env.LIVE_PRODUCTION_ENABLED !== "true") throw new HttpError(403, "Live Production is not enabled. Use Simulator mode.");
    const person = personById(ctx, agentId);
    if (!person) throw new HttpError(404, `Demo user ${agentId} not found`);
    const s = ctx.sessions.create(person.id, "production", "ewallet");
    writeAudit(ctx.db, { actor: person.id, action: "auth.live_switched", target: person.id, payload: { from: current.agentId, agentId: person.id, world: "ewallet" } });
    reply.header("set-cookie", `${SESSION_COOKIE}=${s.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${8 * 3600}`);
    return Session.parse({ token: s.token, agentId: person.id, agentName: person.name, mode: s.mode, world: s.world, expiresAt: new Date(s.expiresAt).toISOString(), role: person.role, team: ctx.scenarios.live.brand.team, permissions: person.permissions });
  });

  /** The people the header's Switch Demo User offers. A Live session sees them in the Live team. */
  app.get("/v1/auth/demo-users", async (req) => {
    const live = ctx.sessions.get(tokenOf(req))?.world === "ewallet";
    return DemoUsers.parse({ users: allPeople(ctx).map((p) => ({ id: p.id, name: p.name, role: p.role, team: live ? ctx.scenarios.live.brand.team : p.team, permissions: p.permissions })) });
  });
}
