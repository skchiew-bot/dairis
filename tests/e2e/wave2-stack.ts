import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { SCRATCH } from "./helpers";

/** Screenshots a person looks at (docs/delivery/evidence), 1366 x 768 at deviceScaleFactor 1. Kept to a few per spec. */
export const EVIDENCE = resolve(process.cwd(), "docs/delivery/evidence");
mkdirSync(EVIDENCE, { recursive: true });

/** A Bearer header for one demo person, signed in from the test process, so the page keeps its own session and cookie. */
export async function bearerFor(api: string, agentId: "chiew" | "rina" | "aisyah"): Promise<{ authorization: string }> {
  const r = await fetch(`${api}/v1/auth/demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "simulator", agentId }) });
  if (!r.ok) throw new Error(`${agentId} sign-in answered ${r.status}`);
  return { authorization: `Bearer ${((await r.json()) as { token: string }).token}` };
}

/**
 * Private stacks (API, simulator, web) for the wave 2 browser specs: 20 Demo Control Center, 21 Agent Monitoring and 22 composer guards.
 * Each spec gets its own ports and database, so it plays its chats from the start without depending on what the earlier specs played.
 * The same Mock provider, network guard and fake Mailpit as the other stacks. Reminders, reply consolidation, the send pause, the next step
 * check and keep-warm start off; a spec turns the send pause on through PUT /v1/settings/chat-timing as Rina K. Every process is started
 * here and stopped by PID.
 */
export type StackName = "demo" | "monitoring" | "guards";
const PORTS: Record<StackName, { api: number; sim: number; web: number }> = {
  demo: { api: 4032, sim: 4132, web: 5195 },
  monitoring: { api: 4033, sim: 4133, web: 5196 },
  guards: { api: 4034, sim: 4134, web: 5197 },
};

export interface Stack {
  /** The web app (Vite) and the Airis API on this stack's ports. */
  web: string;
  api: string;
  /** This stack's database file, for read-only audit queries. */
  db: string;
  stop: () => void;
}

/** What the network guard refused in this stack's API and simulator: empty when nothing tried to leave this machine. */
export const blockedBy = (name: StackName): string[] => {
  const log = `${SCRATCH}/e2e-${name}-network-guard.log`;
  if (!existsSync(log)) return [`${log} is missing: the network guard did not run`];
  return readFileSync(log, "utf8").split("\n").filter((l) => l.includes("BLOCKED"));
};

const env = (name: StackName): NodeJS.ProcessEnv => {
  const p = PORTS[name];
  return {
    ...process.env,
    API_PORT: String(p.api),
    SIM_PORT: String(p.sim),
    WEB_PORT: String(p.web),
    API_URL: `http://127.0.0.1:${p.api}`,
    DATABASE_PATH: `${SCRATCH}/e2e-${name}.db`,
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
    NETWORK_GUARD_LOG: `${SCRATCH}/e2e-${name}-network-guard.log`,
    NODE_OPTIONS: `--import ${process.cwd()}/tests/support/network-guard.mjs`,
  };
};

async function waitFor(url: string, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} did not come up`);
}

export async function startStack(name: StackName): Promise<Stack> {
  const p = PORTS[name];
  const e = env(name);
  const db = e.DATABASE_PATH!;
  for (const f of [db, `${db}-wal`, `${db}-shm`, e.NETWORK_GUARD_LOG!]) rmSync(f, { force: true });
  const reset = spawnSync("pnpm", ["-s", "db:reset"], { env: e, encoding: "utf8" });
  if (reset.status !== 0) throw new Error(`db:reset failed: ${reset.stderr}`);
  const procs: ChildProcess[] = [];
  const run = (args: string[]) => {
    const proc = spawn("pnpm", args, { env: e, detached: true, stdio: "ignore" });
    procs.push(proc);
  };
  const stop = () => { for (const proc of procs) { if (proc.pid) { try { process.kill(-proc.pid, "SIGTERM"); } catch { /* already gone */ } } } };
  const web = `http://127.0.0.1:${p.web}`;
  const api = `http://127.0.0.1:${p.api}`;
  try {
    run(["--filter", "@dairis/api", "exec", "tsx", "src/server.ts"]);
    await waitFor(`${api}/health`);
    run(["--filter", "@dairis/simulator", "exec", "tsx", "src/index.ts"]);
    run(["--filter", "@dairis/web", "exec", "vite", "--port", String(p.web), "--strictPort"]);
    await waitFor(`http://127.0.0.1:${p.sim}/health`);
    await waitFor(`${web}/`);
  } catch (err) { stop(); throw err; }
  return { web, api, db, stop };
}
