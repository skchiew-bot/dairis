import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { CORRELATION_HEADER, LiveNextResponse, RevealResponse, Session } from "@dairis/contracts";
import { schema } from "@dairis/db";
import type { App } from "./app.js";
import type { AppEnv } from "./context.js";
import { AS_SIMULATOR, bearerFor, freshDb, makeTestApp, PHONES, routesOf, TEST_SIMULATOR_KEY, waPayload, type RegisteredRoute } from "./testing.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";
import { guardedSettingsRoutes } from "./auth/permissions.js";
import { hashPassword } from "./auth/livePassword.js";
import { writeAudit } from "./audit/index.js";

/**
 * API security: who may call what, masked fields, model keys, Live Production, append-only tables, hostile input and the two worlds.
 * Every route list here is read from the app itself (routesOf, Fastify's onRoute hook), so a route added later is swept too.
 */

beforeAll(() => {
  freshDb();
}, 120_000);

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});
async function boot(env: AppEnv = {}) {
  const app = await makeTestApp({ AIRIS_AUTO_DELAY_MS: 0, ...env }, { caller: "none" });
  apps.push(app);
  return app;
}

const key = (r: { method: string; url: string }) => `${r.method === "HEAD" ? "GET" : r.method} ${r.url}`;
/** Every route once per method. HEAD is the GET handler (Fastify adds it), so it is swept and classified as its GET. */
const sweepable = (app: App) => routesOf(app);
const placeholder = (url: string) => url.replace(/:[A-Za-z]+/g, "x").replace(/\*$/, "x");
const NADIA = "C-1001";
let seq = 0;

// ---------------------------------------------------------------------------------------------------------------------------------
// Which routes answer without a session
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Routes that answer with no credentials at all, each checked in the code. Every other route answers 401 to a request that has
 * neither a session nor the simulator's key (auth/access.ts): nothing is open by default any more.
 * GET /v1/events is not here: it has its own token rule (?token= or the airis_session cookie, because EventSource cannot send headers,
 * or the simulator's key) and answers 401 without one, so the sweep checks it like any other route.
 */
const PUBLIC: Record<string, string> = {
  "OPTIONS *": "CORS preflight (@fastify/cors). A browser sends it with no credentials before any cross-origin call.",
  "GET /health": "Liveness probe for Docker and Dokploy. Answers { ok, service, version } and nothing else.",
  "GET /v1/meta": "The sign-in page reads the data mode, the provider and whether Live is enabled before anyone signs in. Holds no key (see the model key test).",
  "POST /v1/auth/demo": "Simulator sign-in. A Live (production) sign-in through it is refused with 403.",
  "POST /v1/auth/live": "Live sign-in: username and scrypt password, 403 unless LIVE_PRODUCTION_ENABLED is true, 429 after 5 failures.",
  "GET /v1/auth/session": "Says only whether the caller's own token is still active, so the web app can tell an expired session from a dropped connection.",
  "POST /v1/auth/sign-out": "Ends the caller's own session if there is one; without one it changes nothing.",
  "GET /v1/auth/demo-users": "Switch Demo User on the sign-in page: the fictional demo staff, their roles and permissions.",
  "GET /v1/settings": "Display settings only (blinking alerts, the API activity bar, turn arrows): the web app loads them before anyone signs in. Changing them needs settings.manage.",
};

/**
 * For the chat simulator's key only: a signed-in person of any role gets 401 here too. The simulator plays the channel providers (which
 * would sign their own webhooks), and the customer turns carry a fictional Live customer's full phone and name and can start model calls.
 */
const SIMULATOR_ONLY: Record<string, string> = {
  "POST /v1/channels/whatsapp/webhook": "Channel gateway: the simulator plays the WhatsApp Cloud API.",
  "POST /v1/channels/live-chat/webhook": "Channel gateway: the simulator plays the Live Chat widget.",
  "POST /v1/channels/email/inbound": "Channel gateway: the simulator plays the mail gateway.",
  "POST /v1/simulator/customer-turn": "What the customer says next (free-text mode, and every Live chat): returns the customer's full phone and name to post the webhook.",
  "POST /v1/simulator/survey-reply": "A Live customer's answer to Caira's survey email.",
  "POST /v1/simulator/live/next": "The next Live customer, with the full phone and name to post the webhook.",
  "POST /v1/simulator/live/chase": "A Live customer the agent left waiting writes again, with the full phone and name.",
};

/** The simulator's key or a signed-in session: reads the simulator needs, and the demo controls a presenter also uses. */
const SIMULATOR_OR_SESSION = [
  "GET /v1/events",
  "GET /v1/demo/run",
  "GET /v1/chats",
  "GET /v1/chats/:id",
  "GET /v1/chats/:id/airis",
  "POST /v1/simulator/chats/:id/quiet",
  "POST /v1/simulator/chats/:id/another-account",
  "GET /v1/simulator/chats/:id/inquiry-turn",
  "GET /v1/simulator/chats/:id/articulator-turn",
  "POST /v1/simulator/chats/:id/inquiries/:number/authorise",
  "POST /v1/simulator/email",
];

describe("route sweep: without a session", () => {
  it("reads every route from the app, not from a list", async () => {
    const app = await boot();
    const routes = sweepable(app);
    expect(routes.length).toBeGreaterThan(100);
    // Fastify knows each one (hasRoute cannot look up the CORS preflight's wildcard, so that one is left out of this cross-check).
    for (const r of routes.filter((x) => x.url !== "*")) expect(app.hasRoute({ method: r.method as "GET", url: r.url }), key(r)).toBe(true);
    expect(routes.map(key)).toEqual(expect.arrayContaining(["GET /health", "POST /v1/chats/:id/reveal", "PUT /v1/settings/chat-timing", "GET /v1/events"]));
    // The lists name real routes only, so a renamed route cannot hide here.
    const known = new Set(routes.map(key));
    for (const k of [...Object.keys(PUBLIC), ...Object.keys(SIMULATOR_ONLY), ...SIMULATOR_OR_SESSION]) expect(known.has(k), k).toBe(true);
    expect(SIMULATOR_OR_SESSION.filter((k) => k in PUBLIC || k in SIMULATOR_ONLY)).toEqual([]);
  });

  it("answers 401 with { error } on every route except the public ones, and never an unhandled 500", async () => {
    const app = await boot();
    const answered: Array<{ route: string; head: boolean; status: number; body: string }> = [];
    for (const r of sweepable(app)) {
      const res = await app.inject({ method: r.method as "GET", url: placeholder(r.url), ...(r.method === "POST" || r.method === "PUT" ? { payload: {} } : {}), ...(r.method === "OPTIONS" ? { headers: { origin: "http://localhost:5173", "access-control-request-method": "POST" } } : {}) });
      answered.push({ route: key(r), head: r.method === "HEAD", status: res.statusCode, body: res.body });
    }
    // The one 5xx allowed is a deliberate 503 for a dependency that is down (the test env points Mailpit at a closed port).
    for (const a of answered) expect(a.status === 500 || (a.status > 500 && a.status !== 503), `${a.route} answered ${a.status}: ${a.body.slice(0, 120)}`).toBe(false);
    for (const a of answered.filter((x) => x.status === 503)) expect(JSON.parse(a.body), a.route).toEqual({ error: expect.stringMatching(/not reachable/) });
    const open = [...new Set(answered.filter((a) => a.status !== 401).map((a) => a.route))].sort();
    expect(open).toEqual(Object.keys(PUBLIC).sort());
    // A HEAD answer has no body by definition; its GET twin carries the { error }.
    for (const a of answered.filter((x) => x.status === 401 && !x.head)) expect(JSON.parse(a.body), a.route).toEqual({ error: expect.any(String) });
    expect(answered.filter((x) => x.status === 401 && !x.head).length).toBeGreaterThan(100);
  });

  it("answers 401 on the event stream without a token, and with an unknown or ended one", async () => {
    const app = await boot();
    expect((await app.inject("/v1/events")).statusCode).toBe(401);
    expect((await app.inject("/v1/events?token=not-a-real-token")).statusCode).toBe(401);
    const { authorization } = await bearerFor(app, "chiew");
    const token = authorization.slice("Bearer ".length);
    await app.inject({ method: "POST", url: "/v1/auth/sign-out", headers: { authorization } });
    expect((await app.inject(`/v1/events?token=${token}`)).statusCode).toBe(401);
    expect((await app.inject({ url: "/v1/settings/history", headers: { authorization } })).statusCode).toBe(401);
  });
});

describe("the simulator's private key", () => {
  it("opens the simulator-only routes, and a signed-in person of any role gets 401 there", async () => {
    const app = await boot();
    for (const k of Object.keys(SIMULATOR_ONLY)) {
      const [method, url] = k.split(" ");
      for (const person of ["chiew", "aisyah", "rina"]) {
        const res = await app.inject({ method: method as "POST", url, payload: {}, headers: await bearerFor(app, person) });
        expect([k, person, res.statusCode, res.json()]).toEqual([k, person, 401, { error: "Only the chat simulator may call this route" }]);
      }
      const res = await app.inject({ method: method as "POST", url, payload: {}, headers: AS_SIMULATOR });
      expect(res.statusCode, k).not.toBe(401);
    }
  });

  it("a wrong, empty or near-miss key is refused like no key at all", async () => {
    const app = await boot();
    for (const wrong of ["wrong", " ", TEST_SIMULATOR_KEY.slice(0, -1), `${TEST_SIMULATOR_KEY}x`, TEST_SIMULATOR_KEY.toUpperCase()]) {
      const res = await app.inject({ method: "POST", url: "/v1/simulator/live/next", headers: { [SIMULATOR_KEY_HEADER]: wrong } });
      expect(res.statusCode, JSON.stringify(wrong)).toBe(401);
    }
  });

  it("with the key alone, only the public routes, the simulator's routes and its reads answer; every route for a person is 401", async () => {
    const app = await boot();
    const open = new Set<string>();
    for (const r of sweepable(app)) {
      if (r.url === "/v1/events" || r.url === "/v1/demo/run" || r.method === "OPTIONS") continue; // the stream never ends; a reset is not a read
      const res = await app.inject({ method: r.method as "GET", url: placeholder(r.url), headers: AS_SIMULATOR, ...(r.method === "POST" || r.method === "PUT" ? { payload: {} } : {}) });
      expect(res.statusCode, key(r)).not.toBe(500);
      if (res.statusCode !== 401) open.add(key(r));
    }
    const allowed = new Set([...Object.keys(PUBLIC), ...Object.keys(SIMULATOR_ONLY), ...SIMULATOR_OR_SESSION]);
    expect([...open].filter((k) => !allowed.has(k)).sort()).toEqual([]);
    expect(open.size).toBeGreaterThan(15);
    // GET /v1/demo/run with the key reads the run (the simulator plays the set); POST /v1/demo/run still needs a presenter.
    expect((await app.inject({ url: "/v1/demo/run", headers: AS_SIMULATOR })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/v1/demo/run", payload: { setId: "A" }, headers: AS_SIMULATOR })).statusCode).toBe(401);
  });

  it("a person is judged as that person even when the key rides along: no permission is borrowed from it", async () => {
    const app = await boot();
    const aisyah = await bearerFor(app, "aisyah");
    expect((await app.inject({ url: "/v1/demo/run", headers: { ...aisyah, [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY } })).statusCode).toBe(403);
  });

  it("is the actor of what it does, and a chat action is audited as the signed-in person, not the chat's agent", async () => {
    const app = await boot();
    const chiew = await bearerFor(app, "chiew");
    const rina = await bearerFor(app, "rina");
    await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" }, headers: chiew });
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", headers: AS_SIMULATOR, payload: waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", `act-${++seq}`) });
    await app.ctx.engine.settled();
    expect(app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, NADIA)).get()!.agentId).toBe("chiew");
    // Rina (Team Lead) acts in Chiew's chat: the audit row names Rina.
    expect((await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/waiting`, payload: { waitingOn: "customer" }, headers: rina })).statusCode).toBe(200);
    const waiting = app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.target === NADIA && a.action.startsWith("chat.waiting"));
    expect(waiting.map((a) => a.actor)).toEqual(["rina"]);
    // The simulator's demo control is audited as the simulator, never as a member of staff.
    expect((await app.inject({ method: "POST", url: `/v1/simulator/chats/${NADIA}/quiet`, payload: { quiet: true }, headers: AS_SIMULATOR })).statusCode).toBe(200);
    expect(app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.action === "simulator.customer_quiet").map((a) => a.actor)).toEqual(["simulator"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Settings changes need settings.manage
// ---------------------------------------------------------------------------------------------------------------------------------

describe("settings changes: Team Lead only", () => {
  const CHANGES = new Set(["PUT", "POST", "PATCH", "DELETE"]);
  const settingsChanges = (app: App) => sweepable(app).filter((r) => r.url.startsWith("/v1/settings") && CHANGES.has(r.method));

  it("finds the same changing routes as the settings guard, and there are some", async () => {
    const app = await boot();
    const found = settingsChanges(app).map(key).sort();
    expect(found.length).toBeGreaterThanOrEqual(7);
    expect(found).toEqual(guardedSettingsRoutes(app.ctx).map(key).sort());
  });

  it("answers 403 to Chiew (Agent) and Aisyah (QA Reviewer) on every one, writes one access.denied each, and changes nothing", async () => {
    const app = await boot();
    const routes = settingsChanges(app);
    const before = JSON.stringify(app.ctx.db.select().from(schema.settings).all());
    for (const person of ["chiew", "aisyah"]) {
      const headers = await bearerFor(app, person);
      for (const r of routes) {
        const res = await app.inject({ method: r.method as "PUT", url: r.url, payload: { anything: 1 }, headers });
        expect(res.statusCode, `${person} ${key(r)}`).toBe(403);
        expect(res.json()).toEqual({ error: "Only a Team Lead can change settings" });
      }
    }
    const denied = app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "access.denied")).all().map((a) => ({ actor: a.actor, ...JSON.parse(a.payload!) }));
    const expected = ["chiew", "aisyah"].flatMap((actor) => routes.map((r) => ({ actor, permission: "settings.manage", method: r.method, route: r.url })));
    expect(denied).toEqual(expected);
    expect(JSON.stringify(app.ctx.db.select().from(schema.settings).all())).toBe(before);
    expect(app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "settings.updated")).all()).toEqual([]);
  });

  it("answers 200 to Rina (Team Lead) with a valid body (the values she just read) and 400 { error } for an invalid one", async () => {
    const app = await boot();
    const rina = await bearerFor(app, "rina");
    for (const r of settingsChanges(app)) {
      const current = await app.inject({ url: r.url, headers: rina });
      expect(current.statusCode, `GET ${r.url}`).toBe(200);
      const ok = await app.inject({ method: r.method as "PUT", url: r.url, payload: current.json(), headers: rina });
      expect(ok.statusCode, `${key(r)} ${ok.body.slice(0, 200)}`).toBe(200);
      const bad = await app.inject({ method: r.method as "PUT", url: r.url, payload: [], headers: rina });
      expect(bad.statusCode, key(r)).toBe(400);
      expect(bad.json()).toEqual({ error: expect.any(String) });
    }
    expect(app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "access.denied")).all()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Masked fields
// ---------------------------------------------------------------------------------------------------------------------------------

describe("masked fields", () => {
  /** Nadia's chat (C-1001) as Chiew, the bus events it publishes, and her full values as stored. */
  async function nadia(app: App) {
    const events: unknown[] = [];
    app.ctx.bus.subscribe((e) => events.push(e));
    const chiew = await bearerFor(app, "chiew");
    const hook = `test-webhook-${++seq}-0000`;
    await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" }, headers: chiew });
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", `sec-${++seq}`), headers: { ...AS_SIMULATOR, [CORRELATION_HEADER]: hook } });
    await app.ctx.engine.settled();
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", headers: AS_SIMULATOR, payload: waPayload(PHONES.nadia, "Yes, I’m here.", `sec-${++seq}`) });
    await app.ctx.engine.settled();
    const chat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, NADIA)).get()!;
    const customer = app.ctx.db.select().from(schema.customers).where(eq(schema.customers.id, chat.customerId)).get()!;
    const verify = async () => {
      await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/actions`, payload: { type: "verify_identity" }, headers: chiew });
      await app.ctx.engine.settled();
      for (const t of ["[answer: date of birth]", "[answer: NRIC last 4]", "[answer: postcode]"]) {
        await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", headers: AS_SIMULATOR, payload: waPayload(PHONES.nadia, t, `sec-${++seq}`) });
        await app.ctx.engine.settled();
      }
    };
    return { chiew, hook, customer, events, verify };
  }
  const reveal = (app: App, field: string, headers: Record<string, string>) => app.inject({ method: "POST", url: `/v1/chats/${NADIA}/reveal`, payload: { field }, headers });
  const audits = (app: App, action: string) => app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, action)).all();

  it("answers 403 before identity verification, audited chat.reveal_denied with no value", async () => {
    const app = await boot();
    const n = await nadia(app);
    for (const field of ["name", "nric", "phone"]) {
      const r = await reveal(app, field, n.chiew);
      expect(r.statusCode, field).toBe(403);
      expect(r.json()).toEqual({ error: expect.stringMatching(/^verify_identity_required/) });
    }
    const denied = audits(app, "chat.reveal_denied");
    expect(denied.map((a) => JSON.parse(a.payload!))).toEqual(["name", "nric", "phone"].map((field) => ({ field, reason: "verify_identity_required" })));
    expect(audits(app, "chat.field_revealed")).toEqual([]);
  });

  it("needs a signed-in session, and audits the person who saw the value", async () => {
    const app = await boot();
    const n = await nadia(app);
    await n.verify();
    expect((await reveal(app, "nric", {})).statusCode).toBe(401);
    expect(audits(app, "chat.field_revealed")).toEqual([]);
    const shown = RevealResponse.parse((await reveal(app, "nric", await bearerFor(app, "aisyah"))).json());
    const row = audits(app, "chat.field_revealed").find((a) => a.id === shown.auditId)!;
    expect(row.actor).toBe("aisyah");
  });

  it("after verification returns one field for 3 seconds, one at a time, each audited chat.field_revealed without the value", async () => {
    const app = await boot();
    const n = await nadia(app);
    await n.verify();
    const first = await reveal(app, "nric", n.chiew);
    expect(first.statusCode).toBe(200);
    // Exactly one field: its name, its value, how long it shows and the audit row. No other personal field rides along.
    expect(Object.keys(first.json()).sort()).toEqual(["auditId", "field", "ttlSeconds", "value"]);
    const nric = RevealResponse.parse(first.json());
    expect(nric).toMatchObject({ field: "nric", value: n.customer.nricFull, ttlSeconds: 3 });
    const phone = RevealResponse.parse((await reveal(app, "phone", n.chiew)).json());
    expect(phone).toMatchObject({ field: "phone", value: n.customer.phoneFull, ttlSeconds: 3 });
    const rows = audits(app, "chat.field_revealed");
    expect(rows.map((r) => r.id)).toEqual([nric.auditId, phone.auditId]);
    expect(rows.map((r) => ({ actor: r.actor, target: r.target, ...JSON.parse(r.payload!) }))).toEqual([
      { actor: "chiew", target: NADIA, field: "nric", ttlSeconds: 3, endedPrevious: null, customerId: n.customer.id },
      // The phone ends the NRIC that was still showing: one field at a time.
      { actor: "chiew", target: NADIA, field: "phone", ttlSeconds: 3, endedPrevious: "nric", customerId: n.customer.id },
    ]);
    expect(JSON.stringify(rows)).not.toContain(n.customer.nricFull);
    expect(JSON.stringify(rows)).not.toContain(n.customer.phoneFull);
  });

  it("never puts a full NRIC, phone or name in the chat list, the chat, the audit trail, the trace, the demo events or the event stream", async () => {
    const app = await boot();
    const n = await nadia(app);
    await n.verify();
    const rid = `test-reveal-${++seq}-0000`;
    for (const field of ["name", "nric", "phone"]) expect((await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/reveal`, payload: { field }, headers: { ...n.chiew, [CORRELATION_HEADER]: rid } })).statusCode).toBe(200);
    const c = n.customer;
    const digits = (s: string) => s.replace(/\D/g, "");
    const full = [c.nricFull, digits(c.nricFull), c.phoneFull, digits(c.phoneFull), c.nameFull];
    // The masked forms are different from the full ones, so the check below means something.
    for (const masked of [c.nricMasked, c.phoneMasked, c.nameMasked]) expect(full).not.toContain(masked);
    const reads: Record<string, string> = {};
    for (const url of ["/v1/chats", `/v1/chats/${NADIA}`, `/v1/chats/${NADIA}/airis`, `/v1/chats/${NADIA}/audit`, `/v1/customers/${c.id}/journey`, "/v1/demo/events", `/v1/demo/chats/${NADIA}`, `/v1/observability/trace/${rid}`, `/v1/observability/trace/${n.hook}`]) {
      const r = await app.inject({ url, headers: n.chiew });
      expect(r.statusCode, url).toBe(200);
      reads[url] = r.body;
    }
    reads["event stream"] = JSON.stringify(n.events);
    reads.audit_events = JSON.stringify(app.ctx.db.select().from(schema.auditEvents).all().filter((a) => a.target === NADIA || a.target === c.id));
    for (const [where, body] of Object.entries(reads)) for (const value of full) expect(body.includes(value), `${where} holds ${value}`).toBe(false);
    // The masked NRIC is what the chat shows instead.
    expect(reads[`/v1/chats/${NADIA}`]).toContain(c.nricMasked);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Model keys
// ---------------------------------------------------------------------------------------------------------------------------------

describe("model keys and the simulator's key never leave the API process", () => {
  const ANTHROPIC = "sk-ant-test-SECRET123";
  const OPENAI = "sk-test-SECRET456";
  const leaks = (text: string) => [ANTHROPIC, OPENAI, "SECRET123", "SECRET456", TEST_SIMULATOR_KEY].filter((s) => text.includes(s));

  it("appear in no response body or header of any route, as Rina, as the simulator or as nobody, nor in audit_events or ai_usage", async () => {
    const app = await boot({ AI_PROVIDER: "mock", ANTHROPIC_API_KEY: ANTHROPIC, OPENAI_API_KEY: OPENAI, ANTHROPIC_MODEL: "claude-test", OPENAI_MODEL: "gpt-test" });
    const rina = await bearerFor(app, "rina");
    // Real data behind the ids, so the GETs answer with content: Nadia's chat, AI calls, an audit trail.
    await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" }, headers: rina });
    const hook = `test-keys-${++seq}-0000`;
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", payload: waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", `key-${++seq}`), headers: { ...AS_SIMULATOR, [CORRELATION_HEADER]: hook } });
    await app.ctx.engine.settled();
    await app.inject({ method: "POST", url: `/v1/chats/${NADIA}/messages`, payload: { text: "Asia Roam is RM 38 for 7 days." }, headers: rina });
    await app.ctx.engine.settled();
    const db = app.ctx.db;
    const ids: Record<string, string> = {
      chat: NADIA,
      customer: db.select().from(schema.chats).where(eq(schema.chats.id, NADIA)).get()!.customerId,
      evaluation: db.select().from(schema.evaluations).get()!.id,
      survey: db.select().from(schema.surveys).get()!.id,
      goldCase: db.select().from(schema.goldCases).get()!.id,
      playbook: db.select().from(schema.playbooks).get()!.id,
      knowledge: app.ctx.scenarios.gold.knowledgeArticles[0].id,
    };
    const fill = (url: string) =>
      url
        .replace(/^\/v1\/(customers)\/:id/, `/v1/$1/${ids.customer}`)
        .replace(/^\/v1\/agents\/:id/, "/v1/agents/chiew")
        .replace(/^\/v1\/evaluations\/:id/, `/v1/evaluations/${ids.evaluation}`)
        .replace(/^\/v1\/surveys\/:id/, `/v1/surveys/${ids.survey}`)
        .replace(/^\/v1\/gold-cases\/:id/, `/v1/gold-cases/${ids.goldCase}`)
        .replace(/^\/v1\/playbooks\/:id/, `/v1/playbooks/${ids.playbook}`)
        .replace(/^\/v1\/knowledge\/:id/, `/v1/knowledge/${ids.knowledge}`)
        .replace(":correlationId", hook)
        .replace(":playbookId", ids.playbook)
        .replace(":goldCaseId", ids.goldCase)
        .replace(":file", "roi")
        .replace(":id", ids.chat);
    const seen: string[] = [];
    let gets = 0;
    for (const r of sweepable(app).filter((x) => x.method === "GET")) {
      // The event stream never ends; it is read below over a real connection.
      if (r.url === "/v1/events") continue;
      const url = fill(r.url);
      for (const headers of [rina, {}, AS_SIMULATOR]) {
        const res = await app.inject({ url, headers });
        if (headers === rina && res.statusCode === 200) gets++;
        seen.push(`${url} ${res.statusCode} ${JSON.stringify(res.headers)} ${res.body}`);
      }
    }
    // Most GETs answered with real content, so the check covered something.
    expect(gets).toBeGreaterThan(50);
    // Every POST and PUT too, with an empty body, as Rina and with no session: error messages must not echo configuration either.
    for (const r of sweepable(app).filter((x) => x.method === "POST" || x.method === "PUT")) {
      if (r.url === "/v1/demo/run") continue; // a reset would wipe the rows this test reads below
      // Sign Out is tried without a session only: with Rina's it would end the session the event stream uses below.
      for (const headers of r.url === "/v1/auth/sign-out" ? [{}] : [rina, {}, AS_SIMULATOR]) {
        const res = await app.inject({ method: r.method as "POST", url: fill(r.url), payload: {}, headers });
        seen.push(`${r.url} ${res.statusCode} ${JSON.stringify(res.headers)} ${res.body}`);
      }
    }
    expect(seen.flatMap(leaks)).toEqual([]);
    const meta = (await app.inject("/v1/meta")).json();
    expect(meta).toMatchObject({ aiProvider: "mock" });

    // The event stream, over a real connection, while something happens.
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const ctl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/v1/events?token=${rina.authorization.slice(7)}`, { signal: ctl.signal });
    const reader = res.body!.getReader();
    let stream = JSON.stringify(Object.fromEntries(res.headers.entries()));
    const reading = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          stream += new TextDecoder().decode(value);
        }
      } catch {
        // aborted
      }
    })();
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", headers: AS_SIMULATOR, payload: waPayload(PHONES.nadia, "Thanks!", `key-${++seq}`) });
    await app.ctx.engine.settled();
    await new Promise((r) => setTimeout(r, 100));
    ctl.abort();
    await reading;
    expect(stream).toContain("message.received");
    expect(leaks(stream)).toEqual([]);

    const stored = JSON.stringify([db.select().from(schema.auditEvents).all(), db.select().from(schema.aiUsage).all(), db.select().from(schema.settings).all()]);
    expect(leaks(stored)).toEqual([]);
    expect(db.select().from(schema.aiUsage).all().filter((u) => u.correlationId === hook).length).toBeGreaterThan(0);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Live Production stays closed until approved
// ---------------------------------------------------------------------------------------------------------------------------------

describe("Live Production", () => {
  const USER = "demo-owner";
  const PASSWORD = "throwaway-test-password-1";
  const HASH = hashPassword(PASSWORD);

  it("POST /v1/auth/live answers 403 unless LIVE_PRODUCTION_ENABLED is exactly \"true\", even with the right password, and audits it", async () => {
    for (const flag of [undefined, "false", "TRUE", "True", "1", "yes", " true", ""]) {
      const app = await boot({ LIVE_PRODUCTION_ENABLED: flag, LIVE_USERNAME: USER, LIVE_PASSWORD_HASH: HASH });
      const r = await app.inject({ method: "POST", url: "/v1/auth/live", payload: { username: USER, password: PASSWORD } });
      expect(r.statusCode, String(flag)).toBe(403);
      expect(r.json()).toEqual({ error: "Live Production is not enabled. Use Simulator mode." });
      expect(r.headers["set-cookie"]).toBeUndefined();
      const rows = app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "auth.live_denied")).all();
      expect(rows.map((a) => JSON.parse(a.payload!))).toEqual([{ reason: "disabled" }]);
      expect(JSON.stringify(rows)).not.toContain(PASSWORD);
      // Nor through the Simulator sign-in.
      expect((await app.inject({ method: "POST", url: "/v1/auth/demo", payload: { mode: "production" } })).statusCode).toBe(403);
      expect((await app.inject("/v1/meta")).json().liveProductionEnabled).toBe(false);
      await app.close();
      apps.splice(apps.indexOf(app), 1);
    }
  });

  it("signs in only with the flag set to \"true\" (the control case)", async () => {
    const app = await boot({ LIVE_PRODUCTION_ENABLED: "true", LIVE_USERNAME: USER, LIVE_PASSWORD_HASH: HASH });
    const r = await app.inject({ method: "POST", url: "/v1/auth/live", payload: { username: USER, password: PASSWORD } });
    expect(r.statusCode).toBe(200);
    expect(Session.parse(r.json())).toMatchObject({ mode: "production", world: "ewallet" });
  });

  it("a Live (production) session is refused everywhere a person is needed once the flag is off again", async () => {
    const app = await boot({ LIVE_PRODUCTION_ENABLED: "false" });
    const s = app.ctx.sessions.create("chiew", "production", "ewallet");
    const headers = { authorization: `Bearer ${s.token}` };
    for (const url of ["/v1/gold-cases", "/v1/settings/history", "/v1/observability/api", "/v1/monitoring/overview"]) expect((await app.inject({ url, headers })).statusCode, url).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Append-only tables
// ---------------------------------------------------------------------------------------------------------------------------------

describe("append-only tables", () => {
  const now = () => new Date().toISOString();
  const TABLES = ["audit_events", "ai_usage", "wa_service_messages", "reply_interventions"] as const;

  /** A recent row in each table, written the way the API writes it. */
  function recentRows(app: App): Record<(typeof TABLES)[number], string> {
    const db = app.ctx.db;
    const audit = writeAudit(db, { actor: "test", action: "test.row", target: null, payload: { n: 1 } });
    db.insert(schema.aiUsage).values({ id: "use-sec-1", evaluationId: null, task: "emotion", provider: "mock", model: "mock-airis-1", tokensIn: 1, tokensOut: 1, transcriptionMin: 0, costRm: 0, at: now(), chatId: null }).run();
    db.insert(schema.waServiceMessages).values({ id: "wa-sec-1", at: now(), month: now().slice(0, 7), numberId: "KM-CARE", queue: "care", conversationId: "C-sec", sender: "agent", text: "Hello", avoidableRule: null, charged: false }).run();
    db.insert(schema.replyInterventions).values({ id: "ri-sec-1", at: now(), chatId: "C-sec", queue: "care", numberId: "KM-CARE", actorType: "agent", actorId: "chiew", kind: "held" }).run();
    return { audit_events: audit, ai_usage: "use-sec-1", wa_service_messages: "wa-sec-1", reply_interventions: "ri-sec-1" };
  }

  it("refuses UPDATE on every row, through SQL and through Drizzle", async () => {
    const app = await boot();
    const ids = recentRows(app);
    const sqlite = app.ctx.sqlite!;
    for (const t of TABLES) {
      expect(() => sqlite.prepare(`UPDATE ${t} SET at = ? WHERE id = ?`).run("2000-01-01T00:00:00.000Z", ids[t]), t).toThrow(/append-only/);
      // An old seeded row too, not just the one written now.
      const old = sqlite.prepare(`SELECT id FROM ${t} ORDER BY at LIMIT 1`).get() as { id: string };
      expect(() => sqlite.prepare(`UPDATE ${t} SET id = id WHERE id = ?`).run(old.id), `${t} oldest`).toThrow(/append-only/);
    }
    expect(() => app.ctx.db.update(schema.auditEvents).set({ actor: "someone-else" }).where(eq(schema.auditEvents.id, ids.audit_events)).run()).toThrow(/append-only/);
    expect(() => app.ctx.db.update(schema.aiUsage).set({ costRm: 0 }).run()).toThrow(/append-only/);
    expect(app.ctx.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.id, ids.audit_events)).get()!.actor).toBe("test");
  });

  it("refuses DELETE of a recent row, and of every row at once; only a row past the retention period can go", async () => {
    const app = await boot();
    const ids = recentRows(app);
    const sqlite = app.ctx.sqlite!;
    for (const t of TABLES) {
      const count = () => (sqlite.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
      const before = count();
      expect(() => sqlite.prepare(`DELETE FROM ${t} WHERE id = ?`).run(ids[t]), t).toThrow(/retention period/);
      expect(() => sqlite.prepare(`DELETE FROM ${t}`).run(), `${t} all`).toThrow(/retention period/);
      expect(count(), t).toBe(before);
    }
    // The control case: a row older than the retention period (2555 days by default) may be removed.
    writeAudit(app.ctx.db, { actor: "test", action: "test.row" });
    sqlite.prepare("INSERT INTO audit_events (id, actor, action, at) VALUES ('aud-ancient', 'test', 'test.row', '2010-01-01T00:00:00.000Z')").run();
    expect(sqlite.prepare("DELETE FROM audit_events WHERE id = 'aud-ancient'").run().changes).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Hostile input
// ---------------------------------------------------------------------------------------------------------------------------------

describe("hostile input", () => {
  const HOSTILE = ["'", "x' OR '1'='1", "1; DROP TABLE chats;--", "..%2F..%2F..%2Fetc%2Fpasswd", "..%2F..%2Fpackage.json", "%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E", "C-1001'--", "%25%27%22"];

  it("ids with quotes, SQL or ../ answer 400 or 404 with { error } on every route with a path parameter, never 500, and the database is intact", async () => {
    const app = await boot();
    const rina = await bearerFor(app, "rina");
    await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" }, headers: rina });
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", headers: AS_SIMULATOR, payload: waPayload(PHONES.nadia, "Hello", `h-${++seq}`) });
    await app.ctx.engine.settled();
    const count = (t: string) => (app.ctx.sqlite!.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
    const before = { chats: count("chats"), customers: count("customers"), messages: count("messages") };
    const routes = sweepable(app).filter((r) => r.url.includes(":") && r.method !== "HEAD");
    expect(routes.length).toBeGreaterThan(40);
    const wrong: string[] = [];
    let reachedHandler = 0;
    for (const r of routes) {
      for (const bad of HOSTILE) {
        const url = r.url.replace(/:[A-Za-z]+/g, bad);
        const res = await app.inject({ method: r.method as "GET", url, headers: rina, ...(r.method === "GET" ? {} : { payload: {} }) });
        let body: unknown;
        try {
          body = res.json();
        } catch {
          body = res.body;
        }
        const error = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
        if (![400, 404].includes(res.statusCode) || typeof error !== "string") wrong.push(`${r.method} ${url} → ${res.statusCode} ${res.body.slice(0, 120)}`);
        // The router's own 404 says "Not found"; anything else came from a handler that looked the value up.
        if (error !== "Not found") reachedHandler++;
      }
    }
    expect(wrong).toEqual([]);
    expect(reachedHandler).toBeGreaterThan(routes.length * HOSTILE.length * 0.8);
    expect({ chats: count("chats"), customers: count("customers"), messages: count("messages") }).toEqual(before);
  }, 60_000);

  it("hostile query strings are refused or ignored, never 500", async () => {
    const app = await boot();
    const rina = await bearerFor(app, "rina");
    for (const url of [
      "/v1/chats?agent=' OR '1'='1",
      "/v1/whatsapp-cost/interventions?page=-1&pageSize=999999999",
      "/v1/whatsapp-cost/llm-calls?page=1;DROP TABLE ai_usage",
      "/v1/evaluations?route=../../etc&risk='",
      "/v1/gold-cases/sources?q=%27%20OR%201%3D1--",
      "/v1/demo/events?after=' OR 1=1--&limit=99999",
      "/v1/settings/history?limit=-5",
    ]) {
      const r = await app.inject({ url, headers: rina });
      expect(r.statusCode, url).toBeLessThan(500);
      if (r.statusCode >= 400) expect(r.json(), url).toEqual({ error: expect.any(String) });
    }
    expect((app.ctx.sqlite!.prepare("SELECT count(*) AS n FROM ai_usage").get() as { n: number }).n).toBeGreaterThan(0);
  });

  it("refuses an oversized body (413), malformed JSON (400), a poisoned prototype (400), plain text (400) and a type it cannot read (415), each with { error }", async () => {
    const app = await boot();
    const rina = await bearerFor(app, "rina");
    const big = JSON.stringify({ entry: [], pad: "x".repeat(1_100_000) });
    for (const [url, headers] of [["/v1/channels/whatsapp/webhook", AS_SIMULATOR], [`/v1/chats/${NADIA}/messages`, rina], ["/v1/settings/chat-timing", rina]] as const) {
      const method = url.startsWith("/v1/settings") ? "PUT" : "POST";
      const json = { ...headers, "content-type": "application/json" };
      const huge = await app.inject({ method, url, payload: big, headers: json });
      expect(huge.statusCode, url).toBe(413);
      expect(huge.json()).toEqual({ error: expect.any(String) });
      const broken = await app.inject({ method, url, payload: '{"entry": [', headers: json });
      expect(broken.statusCode, url).toBe(400);
      expect(broken.json()).toEqual({ error: expect.any(String) });
      const poisoned = await app.inject({ method, url, payload: '{"__proto__": {"isAdmin": true}, "entry": []}', headers: json });
      expect(poisoned.statusCode, url).toBe(400);
      expect(poisoned.json()).toEqual({ error: expect.any(String) });
      // Fastify reads text/plain as a string, which no request schema accepts.
      const text = await app.inject({ method, url, payload: "hello", headers: { ...headers, "content-type": "text/plain" } });
      expect(text.statusCode, url).toBe(400);
      expect(text.json()).toEqual({ error: expect.any(String) });
      const xml = await app.inject({ method, url, payload: "<entry/>", headers: { ...headers, "content-type": "application/xml" } });
      expect(xml.statusCode, url).toBe(415);
      expect(xml.json()).toEqual({ error: expect.any(String) });
    }
    expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The two worlds: a Simulator session never reaches a Live chat, and a Live session never reaches a Simulator chat
// ---------------------------------------------------------------------------------------------------------------------------------

describe("the two worlds", () => {
  const USER = "demo-owner";
  const PASSWORD = "throwaway-test-password-2";
  const HASH = hashPassword(PASSWORD);

  /** A Simulator chat (Nadia) and a Live chat that has arrived and been answered, and a session for each world. */
  async function twoWorlds() {
    const app = await boot({ LIVE_PRODUCTION_ENABLED: "true", LIVE_USERNAME: USER, LIVE_PASSWORD_HASH: HASH, LIVE_ARRIVAL_MIN_SECONDS: "0", LIVE_ARRIVAL_MAX_SECONDS: "0" });
    const live = { authorization: `Bearer ${Session.parse((await app.inject({ method: "POST", url: "/v1/auth/live", payload: { username: USER, password: PASSWORD } })).json()).token}` };
    const sim = await bearerFor(app, "chiew");
    await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" }, headers: sim });
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", headers: AS_SIMULATOR, payload: waPayload(PHONES.nadia, "I’m going to Tokyo next week, will my data work?", `w-${++seq}`) });
    await app.ctx.engine.settled();
    await app.inject({ method: "POST", url: "/v1/agents/chiew/status", payload: { status: "available" }, headers: live });
    const arrival = LiveNextResponse.parse(await app.ctx.live.next());
    await app.inject({ method: "POST", url: "/v1/channels/whatsapp/webhook", headers: AS_SIMULATOR, payload: waPayload(arrival.from, arrival.opener, `w-${++seq}`) });
    await app.ctx.engine.settled();
    const liveChat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, arrival.chatId)).get()!;
    const telcoChat = app.ctx.db.select().from(schema.chats).where(eq(schema.chats.id, NADIA)).get()!;
    expect(liveChat.world).toBe("ewallet");
    expect(telcoChat.world).toBe("telco");
    return { app, live, sim, liveChat, telcoChat };
  }
  /** Every route that names a chat or a customer in its path. */
  const chatRoutes = (app: App) => sweepable(app).filter((r) => r.method !== "HEAD" && /\/(chats|customers)\/:id/.test(r.url));
  const urlFor = (r: RegisteredRoute, chat: { id: string; customerId: string }) => r.url.replace(/\/customers\/:id/, `/customers/${chat.customerId}`).replace(/:id/, chat.id).replace(":number", "1").replace(/:[A-Za-z]+/g, "x");
  /** Bodies that pass validation, so a refusal comes from the world check and not from a 400. */
  const BODY: Record<string, unknown> = { "/v1/simulator/chats/:id/quiet": { quiet: true } };
  const leaksChat = (body: string, chat: { id: string; customerId: string }) => body.includes(`"${chat.customerId}"`) || body.includes(`"chatId":"${chat.id}"`) || body.includes(`"id":"${chat.id}"`);

  it("a Simulator session gets 404 (or 403) for a Live chat or customer on every route, and a Live session the same for a Simulator chat", async () => {
    const { app, live, sim, liveChat, telcoChat } = await twoWorlds();
    const routes = chatRoutes(app);
    expect(routes.length).toBeGreaterThan(30);
    const wrong: string[] = [];
    const before = JSON.stringify(app.ctx.db.select().from(schema.chats).all().map((c) => ({ ...c })));
    for (const [who, headers, other] of [["Simulator", sim, liveChat], ["Live", live, telcoChat]] as const) {
      for (const r of routes) {
        const url = urlFor(r, other);
        const res = await app.inject({ method: r.method as "GET", url, headers, ...(r.method === "GET" ? {} : { payload: BODY[r.url] ?? {} }) });
        if (![403, 404].includes(res.statusCode) || leaksChat(res.body, other)) wrong.push(`${who} ${r.method} ${url} → ${res.statusCode} ${res.body.slice(0, 140)}`);
      }
    }
    expect(wrong).toEqual([]);
    // Nothing in either world changed.
    expect(JSON.stringify(app.ctx.db.select().from(schema.chats).all().map((c) => ({ ...c })))).toBe(before);
  }, 60_000);

  it("the simulator's key alone is served the Simulator world: a Live chat or customer is 404 (or 401 or 403) on every route", async () => {
    const { app, liveChat } = await twoWorlds();
    const wrong: string[] = [];
    for (const r of chatRoutes(app)) {
      const url = urlFor(r, liveChat);
      const res = await app.inject({ method: r.method as "GET", url, headers: AS_SIMULATOR, ...(r.method === "GET" ? {} : { payload: BODY[r.url] ?? {} }) });
      if (![401, 403, 404].includes(res.statusCode) || leaksChat(res.body, liveChat)) wrong.push(`${r.method} ${url} → ${res.statusCode} ${res.body.slice(0, 140)}`);
    }
    expect(wrong).toEqual([]);
    const list = (await app.inject({ url: "/v1/chats", headers: AS_SIMULATOR })).json() as { chats: Array<{ id: string }> };
    expect(list.chats.length).toBeGreaterThan(0);
    expect(list.chats.map((c) => c.id)).not.toContain(liveChat.id);
  }, 60_000);

  it("each session still reaches its own world (the control case)", async () => {
    const { app, live, sim, liveChat, telcoChat } = await twoWorlds();
    expect((await app.inject({ url: `/v1/chats/${liveChat.id}`, headers: live })).statusCode).toBe(200);
    expect((await app.inject({ url: `/v1/chats/${telcoChat.id}`, headers: sim })).statusCode).toBe(200);
    expect((await app.inject({ url: `/v1/customers/${liveChat.customerId}/journey`, headers: live })).statusCode).toBe(200);
    expect((await app.inject({ url: `/v1/simulator/chats/${telcoChat.id}/inquiry-turn`, headers: sim })).statusCode).toBe(200);
  });
});
