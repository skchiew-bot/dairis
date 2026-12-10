import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The header the API reads the simulator's private key from (apps/api/src/auth/simulatorKey.ts). */
export const SIMULATOR_KEY_HEADER = "x-simulator-key";

/** Repo-root data/airis.db unless DATABASE_PATH says otherwise: the same database path the API uses (packages/db databasePath). */
const databasePath = (env: Record<string, string | undefined>) => resolve(env.DATABASE_PATH ?? new URL("../../../data/airis.db", import.meta.url).pathname);

/** The key file the API keeps when SIMULATOR_KEY is not set: SIMULATOR_KEY_FILE, or simulator.key beside the database. */
export const simulatorKeyFile = (env: Record<string, string | undefined> = process.env) => resolve(env.SIMULATOR_KEY_FILE || join(dirname(databasePath(env)), "simulator.key"));

/** SIMULATOR_KEY, or the key file the API created. Empty while the API has not created it yet. Never logged. */
export function readSimulatorKey(env: Record<string, string | undefined> = process.env): string {
  const given = env.SIMULATOR_KEY?.trim();
  if (given) return given;
  const file = simulatorKeyFile(env);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}
