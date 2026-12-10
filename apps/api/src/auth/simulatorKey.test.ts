import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSimulator, MIN_KEY_LENGTH, resolveSimulatorKey, SIMULATOR_KEY_HEADER, simulatorKeyFile } from "./simulatorKey.js";
import { readSimulatorKey, simulatorKeyFile as simulatorSideFile } from "../../../simulator/src/key.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "airis-simkey-"));
  dirs.push(d);
  return d;
};

describe("the simulator's private key", () => {
  it("SIMULATOR_KEY wins, and a short one stops the API from starting", () => {
    const key = "k".repeat(MIN_KEY_LENGTH);
    expect(resolveSimulatorKey({ SIMULATOR_KEY: `  ${key}  ` })).toBe(key);
    expect(() => resolveSimulatorKey({ SIMULATOR_KEY: "too-short" })).toThrow(/at least 32 characters/);
  });

  it("without SIMULATOR_KEY, creates the key file beside the database once, readable by its owner only, and reads it after", () => {
    const dir = tmp();
    const dbPath = join(dir, "airis.db");
    const first = resolveSimulatorKey({}, { dbPath });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    const file = join(dir, "simulator.key");
    expect(simulatorKeyFile({}, dbPath)).toBe(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(resolveSimulatorKey({}, { dbPath })).toBe(first);
  });

  it("two processes starting together agree on one key", () => {
    const dir = tmp();
    const dbPath = join(dir, "airis.db");
    const keys = Array.from({ length: 5 }, () => resolveSimulatorKey({}, { dbPath }));
    expect(new Set(keys).size).toBe(1);
    expect(readFileSync(join(dir, "simulator.key"), "utf8").trim()).toBe(keys[0]);
  });

  it("refuses a key file that holds a short key", () => {
    const dir = tmp();
    writeFileSync(join(dir, "simulator.key"), "short\n");
    expect(() => resolveSimulatorKey({}, { dbPath: join(dir, "airis.db") })).toThrow(/shorter than 32 characters/);
  });

  it("SIMULATOR_KEY_FILE moves the file; a test database with neither keeps a random key in memory", () => {
    const dir = tmp();
    const file = join(dir, "elsewhere", "sim.key");
    const k = resolveSimulatorKey({ SIMULATOR_KEY_FILE: file });
    expect(readFileSync(file, "utf8").trim()).toBe(k);
    const a = resolveSimulatorKey({}, { inMemory: true });
    const b = resolveSimulatorKey({}, { inMemory: true });
    expect(a).not.toBe(b);
  });

  it("the simulator reads the same file the API writes, for the same DATABASE_PATH", () => {
    const dir = tmp();
    const dbPath = join(dir, "airis.db");
    expect(simulatorSideFile({ DATABASE_PATH: dbPath })).toBe(simulatorKeyFile({}, dbPath));
    expect(readSimulatorKey({ DATABASE_PATH: dbPath })).toBe("");
    const key = resolveSimulatorKey({}, { dbPath });
    expect(readSimulatorKey({ DATABASE_PATH: dbPath })).toBe(key);
    expect(readSimulatorKey({ DATABASE_PATH: dbPath, SIMULATOR_KEY: "from-the-env" })).toBe("from-the-env");
  });

  it("isSimulator compares the header with the key", () => {
    const ctx = { simulatorKey: "s".repeat(40) };
    expect(isSimulator(ctx, { headers: { [SIMULATOR_KEY_HEADER]: "s".repeat(40) } })).toBe(true);
    expect(isSimulator(ctx, { headers: { [SIMULATOR_KEY_HEADER]: "s".repeat(39) } })).toBe(false);
    expect(isSimulator(ctx, { headers: { [SIMULATOR_KEY_HEADER]: "" } })).toBe(false);
    expect(isSimulator(ctx, { headers: {} })).toBe(false);
  });
});
