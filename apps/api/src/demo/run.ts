import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema } from "@dairis/db";
import { DemoRunState, DemoSetId } from "@dairis/contracts";
import { demoChatId, type ChatScenario } from "@dairis/scenarios";
import type { AppContext, Db } from "../context.js";
import { channelRules } from "../chats/channels.js";

/**
 * The Demo Control Center's current run (docs/behavioral-intelligence.md section 8), kept in the settings table under one key so it
 * survives an API restart and pnpm db:reset clears it. Run 0 means no set has been started since the last db:reset.
 */
export const DEMO_RUN_KEY = "demo.run";

const StoredRun = z.object({
  setId: DemoSetId,
  startedAt: z.string(),
  resetSec: z.number().nonnegative(),
  run: z.number().int().positive(),
  /** The highest API evaluation number (EV-89nnn) used before this run's reset, so a new evaluation never reuses an earlier run's id. */
  evaluationFloor: z.number().int().nonnegative().default(0),
});
export type StoredRun = z.infer<typeof StoredRun>;

export function readDemoRun(db: Db): StoredRun | null {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, DEMO_RUN_KEY)).get();
  if (!row) return null;
  try {
    const parsed = StoredRun.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeDemoRun(db: Db, run: StoredRun) {
  const value = JSON.stringify(run);
  db.insert(schema.settings).values({ key: DEMO_RUN_KEY, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
}

/** The chat id a Simulator scenario's chat gets now: the scripted id on run 0, a fresh one on every later run. */
export const runChatIdOf = (db: Db, sc: Pick<ChatScenario, "chatId">) => demoChatId(sc.chatId, readDemoRun(db)?.run ?? 0);

/** GET /v1/demo/run: the set, when it started, and every Simulator scenario's chat id and channel for this run (the set's customers first). */
export function demoRunState(ctx: AppContext): DemoRunState {
  const stored = readDemoRun(ctx.db);
  const telco = ctx.scenarios.chats.filter((c) => c.world !== "ewallet");
  const set = stored ? ctx.scenarios.demo.sets.find((s) => s.id === stored.setId) : undefined;
  const entries = set?.scenarios ?? [];
  const run = stored?.run ?? 0;
  const row = (sc: ChatScenario, channel: ChatScenario["channel"], order: number | null) => ({
    scenarioId: sc.id,
    chatId: demoChatId(sc.chatId, run),
    customerName: sc.customer.maskedName,
    channel,
    inSet: order !== null,
    order,
    pulseCheck: channelRules(channel).pulseCheck,
  });
  const inSet = entries.flatMap((e, i) => {
    const sc = telco.find((c) => c.id === e.scenarioId);
    return sc ? [row(sc, e.channel, i)] : [];
  });
  const rest = telco.filter((c) => !entries.some((e) => e.scenarioId === c.id)).map((c) => row(c, c.channel, null));
  return DemoRunState.parse({ setId: stored?.setId ?? null, startedAt: stored?.startedAt ?? null, resetSec: stored?.resetSec ?? null, run, chats: [...inSet, ...rest] });
}
