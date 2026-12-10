import { DDL, openDb, seed } from "@dairis/db";
import { buildApp, type App, type BuildOptions } from "./app.js";
import type { AppEnv } from "./context.js";
import { SIMULATOR_KEY_HEADER } from "./auth/simulatorKey.js";

/** A fresh in-memory demo database (DDL + seed). Never touches ./data/airis.db. */
let template: Buffer | undefined;
/** The seed holds about 290,000 history rows, so it is built once per test file and each app gets its own copy of the bytes. */
export function freshDb() {
  if (!template) {
    const t = openDb(":memory:");
    t.sqlite.exec(DDL);
    t.sqlite.transaction(() => seed(t.db))();
    template = t.sqlite.serialize();
    t.sqlite.close();
  }
  return openDb(":memory:", template);
}

/** The simulator's private key in every test app (at least 32 characters, as the API requires). */
export const TEST_SIMULATOR_KEY = "test-simulator-key-0123456789abcdef0123456789";

/** The env every test app starts from: the Mock provider, no timers that fire on their own, no mail. */
export const TEST_ENV: AppEnv = { SIMULATOR_KEY: TEST_SIMULATOR_KEY, AI_PROVIDER: "mock", HEARTBEAT_MS: 15000, AIRIS_AUTO_DELAY_MS: 30000, CHAT_REMINDERS: "off", KEEP_WARM: "off", SEND_PAUSE: "off", NEXT_STEP_CHECK: "off", REPLY_CONSOLIDATION: "off", SMTP_HOST: "", MAILPIT_API: "http://127.0.0.1:1" };

export interface RegisteredRoute {
  method: string;
  url: string;
}
const registered = new WeakMap<object, RegisteredRoute[]>();

/** Every route the app registered (one entry per method, HEAD included), in registration order. Read from Fastify's onRoute hook, never a hand-written list. */
export const routesOf = (app: App): RegisteredRoute[] => [...(registered.get(app) ?? [])];

/** Headers for a request from nobody: no session and no simulator key, even in a test app that adds them by default. */
export const ANONYMOUS = { authorization: "", [SIMULATOR_KEY_HEADER]: "" } as const;
/** Headers for a request from the chat simulator alone: its key, no person's session. */
export const AS_SIMULATOR = { authorization: "", [SIMULATOR_KEY_HEADER]: TEST_SIMULATOR_KEY } as const;

/**
 * Who a test app's requests come from when a test names no one. "chiew" (the default): Chiew's Simulator session, the agent the
 * seeded chats belong to, plus the simulator's key, as when the Workbench and the simulator share one demo. A test sets its own
 * authorization (bearerFor), its own key, or ANONYMOUS / AS_SIMULATOR, and that wins; an empty value sends nothing. "none": inject is
 * left exactly as Fastify gives it (the security sweep). Sessions are created in memory, so no sign-in audit row is written.
 */
export type TestCaller = "chiew" | "none";

function withDefaultCaller(app: App) {
  const inject = app.inject.bind(app) as (...a: unknown[]) => unknown;
  let token = "";
  const chiew = () => {
    if (!app.ctx.sessions.get(token)) token = app.ctx.sessions.create("chiew", "simulator").token;
    return token;
  };
  const has = (h: Record<string, unknown>, name: string) => Object.keys(h).some((k) => k.toLowerCase() === name);
  (app as { inject: unknown }).inject = (opts?: unknown, cb?: unknown) => {
    if (opts === undefined) return inject();
    const o: Record<string, unknown> = typeof opts === "string" ? { url: opts } : { ...(opts as Record<string, unknown>) };
    const headers = { ...((o.headers as Record<string, unknown>) ?? {}) };
    if (!has(headers, "authorization") && !has(headers, "cookie")) headers.authorization = `Bearer ${chiew()}`;
    if (!has(headers, SIMULATOR_KEY_HEADER)) headers[SIMULATOR_KEY_HEADER] = TEST_SIMULATOR_KEY;
    for (const k of Object.keys(headers)) if (headers[k] === "") delete headers[k];
    o.headers = headers;
    return cb === undefined ? inject(o) : inject(o, cb);
  };
  return app;
}

export async function makeTestApp(env: AppEnv = {}, opts: Pick<BuildOptions, "db" | "sqlite" | "liveModels"> & { caller?: TestCaller } = {}) {
  const { sqlite, db } = opts.db ? { sqlite: opts.sqlite, db: opts.db } : freshDb();
  const routes: RegisteredRoute[] = [];
  const onRoute = (r: { method: string | string[]; url: string }) => {
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) routes.push({ method: String(m).toUpperCase(), url: r.url });
  };
  const app = await buildApp({ db, sqlite, env: { ...TEST_ENV, ...env }, liveModels: opts.liveModels, onRoute });
  registered.set(app, routes);
  return opts.caller === "none" ? app : withDefaultCaller(app);
}

/**
 * Bearer headers for a seeded demo person, signed in through POST /v1/auth/demo. The default is rina, the Team Lead:
 * every settings change needs settings.manage, so a test that changes settings signs in as her.
 */
export async function bearerFor(app: { inject: App["inject"] }, agentId = "rina"): Promise<{ authorization: string }> {
  const r = await app.inject({ method: "POST", url: "/v1/auth/demo", payload: { mode: "simulator", agentId } });
  if (r.statusCode !== 200) throw new Error(`Sign-in as ${agentId} failed with ${r.statusCode}`);
  return { authorization: `Bearer ${(r.json() as { token: string }).token}` };
}

export const waPayload = (from: string, body: string, id = `wamid.${Math.random().toString(36).slice(2)}`) => ({
  entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: "Test" } }], messages: [{ id, from, timestamp: "1765069200", type: "text" as const, text: { body } }] } }] }],
});

export const PHONES = { nadia: "60120000123", meiLing: "60170002096", jason: "60160007350", farid: "60130004410", priya: "60170002290" };
