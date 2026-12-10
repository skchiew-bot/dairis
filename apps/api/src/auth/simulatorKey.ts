import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { FastifyRequest } from "fastify";
import { databasePath } from "@dairis/db";
import type { AppContext, AppEnv } from "../context.js";
import { sameText } from "./livePassword.js";

/**
 * The simulator's private key. The chat simulator plays the customers and the channel providers, so it calls routes no person may:
 * the channel webhooks, and the customer turns that carry a fictional Live customer's full phone and name. It proves itself with this
 * key in the x-simulator-key header. The key lives in the API and simulator processes only: never in the browser, a response, a log or
 * an audit row.
 */
export const SIMULATOR_KEY_HEADER = "x-simulator-key";
export const MIN_KEY_LENGTH = 32;

/** Where the key is kept when SIMULATOR_KEY is not set: SIMULATOR_KEY_FILE, or simulator.key beside the database. */
export const simulatorKeyFile = (env: Pick<AppEnv, "SIMULATOR_KEY_FILE">, dbPath = databasePath()) => resolve(env.SIMULATOR_KEY_FILE || join(dirname(dbPath), "simulator.key"));

/**
 * The key the API accepts. SIMULATOR_KEY wins (at least 32 characters, or the API refuses to start). Otherwise the key file is read, or
 * created once with a random key (readable by this user only), so pnpm dev, pnpm demo and the container need no setup: the simulator
 * reads the same file. Two processes starting together agree on one key: the file is linked into place only if it does not exist yet.
 * With an in-memory database and no SIMULATOR_KEY (some tests) the key is random and kept in memory only.
 */
export function resolveSimulatorKey(env: Pick<AppEnv, "SIMULATOR_KEY" | "SIMULATOR_KEY_FILE">, opts: { inMemory?: boolean; dbPath?: string } = {}): string {
  const given = env.SIMULATOR_KEY?.trim();
  if (given) {
    if (given.length < MIN_KEY_LENGTH) throw new Error(`SIMULATOR_KEY must be at least ${MIN_KEY_LENGTH} characters`);
    return given;
  }
  if (opts.inMemory && !env.SIMULATOR_KEY_FILE) return randomBytes(32).toString("hex");
  const file = simulatorKeyFile(env, opts.dbPath);
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
    try {
      linkSync(tmp, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    } finally {
      unlinkSync(tmp);
    }
  }
  const key = readFileSync(file, "utf8").trim();
  if (key.length < MIN_KEY_LENGTH) throw new Error(`The simulator key file ${file} holds a key shorter than ${MIN_KEY_LENGTH} characters`);
  return key;
}

/** True when the request carries the simulator's key. Compared in constant time. */
export function isSimulator(ctx: Pick<AppContext, "simulatorKey">, req: Pick<FastifyRequest, "headers">): boolean {
  const sent = req.headers[SIMULATOR_KEY_HEADER];
  return typeof sent === "string" && sent.length > 0 && sameText(sent, ctx.simulatorKey);
}
