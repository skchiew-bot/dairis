import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { SCRATCH } from "./helpers";

/**
 * A private stack (API, simulator, web) on its own ports and its own database, so the reply consolidation spec
 * can walk the chats from the start without depending on what the earlier specs played. REPLY_CONSOLIDATION=off keeps
 * every queue off until the spec turns them on through PUT /v1/settings/reply-consolidation. It uses the same Mock provider,
 * network guard and fake Mailpit as the main stack. Every process is started here and stopped by PID.
 */
export const PORTS = { api: 4024, sim: 4124, web: 5187 };
export const WA_WEB = `http://127.0.0.1:${PORTS.web}`;
const DB = `${SCRATCH}/e2e-whatsapp.db`;
const GUARD = `${SCRATCH}/e2e-whatsapp-network-guard.log`;

const env = (): NodeJS.ProcessEnv => ({
  ...process.env,
  API_PORT: String(PORTS.api),
  SIM_PORT: String(PORTS.sim),
  WEB_PORT: String(PORTS.web),
  API_URL: `http://127.0.0.1:${PORTS.api}`,
  DATABASE_PATH: DB,
  AI_PROVIDER: "mock",
  // Test stacks never read the owner's .env (keys, Live sign-in, providers).
  DAIRIS_NO_DOTENV: "1",
  // The owner may have a model key and a Live sign-in in the environment: a test never sees them.
  ANTHROPIC_API_KEY: "",
  OPENAI_API_KEY: "",
  AI_PROVIDER_LIVE: "",
  LIVE_PRODUCTION_ENABLED: "false",
  LIVE_USERNAME: "",
  LIVE_PASSWORD_HASH: "",
  LIVE_PERSONA_ORDER: "",
  CHAT_REMINDERS: "off",
  REPLY_CONSOLIDATION: "off",
  // Spec 09 turns the queues on and tests the automatic hold and merge (docs/behavioral-intelligence.md 5.7: recommend is the default).
  REPLY_CONSOLIDATION_MODE: "hold",
  SEND_PAUSE: "off",
  NEXT_STEP_CHECK: "off",
  KEEP_WARM: "off",
  SIM_ARRIVAL_SECONDS: "2",
  SIM_REPLY_MIN_SECONDS: "0.3",
  SIM_REPLY_MAX_SECONDS: "0.6",
  SIM_LINE_GAP_SECONDS: "0.4",
  SIM_SURVEY_REPLY_MS: "1500",
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: "1125",
  MAILPIT_API: "http://127.0.0.1:8125",
  LOG_LEVEL: "warn",
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  NETWORK_GUARD_LOG: GUARD,
  NODE_OPTIONS: `--import ${process.cwd()}/tests/support/network-guard.mjs`,
});

async function waitFor(url: string, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} did not come up`);
}

export interface Stack { stop: () => void }

export async function startStack(): Promise<Stack> {
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`, GUARD]) rmSync(f, { force: true });
  const reset = spawnSync("pnpm", ["-s", "db:reset"], { env: env(), encoding: "utf8" });
  if (reset.status !== 0) throw new Error(`db:reset failed: ${reset.stderr}`);
  const procs: ChildProcess[] = [];
  const run = (args: string[]) => {
    const p = spawn("pnpm", args, { env: env(), detached: true, stdio: "ignore" });
    procs.push(p);
  };
  const stop = () => { for (const p of procs) { if (p.pid) { try { process.kill(-p.pid, "SIGTERM"); } catch { /* already gone */ } } } };
  try {
    run(["--filter", "@dairis/api", "exec", "tsx", "src/server.ts"]);
    await waitFor(`http://127.0.0.1:${PORTS.api}/health`);
    run(["--filter", "@dairis/simulator", "exec", "tsx", "src/index.ts"]);
    run(["--filter", "@dairis/web", "exec", "vite", "--port", String(PORTS.web), "--strictPort"]);
    await waitFor(`http://127.0.0.1:${PORTS.sim}/health`);
    await waitFor(`${WA_WEB}/`);
  } catch (e) { stop(); throw e; }
  return { stop };
}
