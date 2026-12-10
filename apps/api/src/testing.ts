import { DDL, openDb, seed } from "@dairis/db";
import { buildApp, type App } from "./app.js";
import type { AppEnv } from "./context.js";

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

export async function makeTestApp(env: AppEnv = {}) {
  const { sqlite, db } = freshDb();
  const app = await buildApp({ db, sqlite, env: { AI_PROVIDER: "mock", HEARTBEAT_MS: 15000, AIRIS_AUTO_DELAY_MS: 30000, CHAT_REMINDERS: "off", KEEP_WARM: "off", SEND_PAUSE: "off", NEXT_STEP_CHECK: "off", REPLY_CONSOLIDATION: "off", SMTP_HOST: "", MAILPIT_API: "http://127.0.0.1:1", ...env } });
  return app;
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
