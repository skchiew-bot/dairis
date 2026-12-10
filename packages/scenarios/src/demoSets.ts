import { z } from "zod";
import { ScenarioChannel } from "./channels.js";

/**
 * demo-sets.yaml: the Demo Control Center's scenario sets (docs/behavioral-intelligence.md sections 7 and 8) and the table that
 * puts every audit action and AI call of the event stream into a category with a sentence-case summary.
 * Shapes match DemoScenarioSet and DemoEventCategory in packages/contracts.
 */
export const DemoSetIdValue = z.enum(["email", "live_chat", "whatsapp", "complex"]);
export type DemoSetIdValue = z.infer<typeof DemoSetIdValue>;
export const DemoCategoryValue = z.enum(["channel", "behaviour", "airis", "agent", "ai", "governance", "system"]);
export type DemoCategoryValue = z.infer<typeof DemoCategoryValue>;

const titleCase = (t: string) => /^[A-Z0-9]/.test(t.trim());
const sentence = z.string().min(1).refine((t) => /^[A-Z]/.test(t.trim()), "sentence case starts with a capital letter");

export const DemoSetEntry = z.object({
  scenarioId: z.string().min(1),
  /** The route the simulator posts this customer to in this set. */
  channel: ScenarioChannel,
  /** Sentence case: what this customer wants, as the presenter tells it. */
  story: sentence,
});
export type DemoSetEntry = z.infer<typeof DemoSetEntry>;

export const DemoSetDef = z.object({
  id: DemoSetIdValue,
  title: z.string().min(1).refine(titleCase, "titles are Title Case"),
  description: sentence,
  /** In arrival order. The simulator posts them one arrival gap apart once the agent is Available. */
  scenarios: z.array(DemoSetEntry).min(1),
  showcases: z.array(sentence).min(1),
  steps: z.array(sentence).min(1),
});
export type DemoSetDef = z.infer<typeof DemoSetDef>;

/** One row of the event table: an exact action, or a prefix ending in "." (e.g. "airis."). The longest match wins. */
export const DemoEventRule = z.object({
  match: z.string().min(1),
  category: DemoCategoryValue,
  /** Sentence case. Placeholders such as {channel} are filled only from whitelisted, non-personal payload fields (apps/api/src/demo/events.ts). */
  summary: sentence,
});
export type DemoEventRule = z.infer<typeof DemoEventRule>;

export const DemoSetsFile = z.object({
  sets: z.array(DemoSetDef).length(4),
  sectionLabels: z.object({ warm: z.string().min(1), pulse: z.string().min(1), active: z.string().min(1), ended: z.string().min(1) }),
  events: z.object({
    /** Title Case labels for the category filters. */
    categories: z.record(DemoCategoryValue, z.string().min(1)),
    rules: z.array(DemoEventRule).min(1),
    /** Summary of one AI call: {task}, {tokensIn}, {tokensOut} and {costRm}. Sentence case after the task label. */
    aiCall: z.string().refine((t) => t.includes("{task}"), "aiCall must contain {task}"),
    aiCacheHit: z.string().refine((t) => t.includes("{task}"), "aiCacheHit must contain {task}"),
    /** Sentence-case label per AI task, e.g. message_check: Message check. */
    aiTasks: z.record(z.string(), sentence),
  }),
});
export type DemoSetsFile = z.infer<typeof DemoSetsFile>;

type ScenarioLike = { id: string; arrival: string; email?: { subject: string }; greetingByChannel?: Partial<Record<z.infer<typeof ScenarioChannel>, unknown[]>> };

/** Problems with the sets against the chat scenarios: unknown ids, repeats, an email without a subject, missing categories. One line each. */
export function demoSetsIssues(file: DemoSetsFile, chats: ScenarioLike[]): string[] {
  const out: string[] = [];
  const ids = new Set(file.sets.map((s) => s.id));
  for (const id of DemoSetIdValue.options) if (!ids.has(id)) out.push(`set ${id} is missing`);
  if (ids.size !== file.sets.length) out.push("two sets share an id");
  for (const set of file.sets) {
    const seen = new Set<string>();
    for (const e of set.scenarios) {
      const sc = chats.find((c) => c.id === e.scenarioId);
      if (!sc) out.push(`${set.id}: unknown scenario ${e.scenarioId}`);
      if (seen.has(e.scenarioId)) out.push(`${set.id}: ${e.scenarioId} appears twice`);
      seen.add(e.scenarioId);
      if (sc && e.channel === "email" && !sc.email?.subject) out.push(`${set.id}: ${e.scenarioId} arrives by email but has no email.subject`);
    }
  }
  for (const c of DemoCategoryValue.options) if (!file.events.categories[c]) out.push(`events.categories has no label for ${c}`);
  const matches = file.events.rules.map((r) => r.match);
  if (new Set(matches).size !== matches.length) out.push("events.rules has a repeated match");
  return out;
}

/** The rule for an action: an exact match first, then the longest prefix rule ("airis."). Null when none applies. */
export function demoEventRule(rules: DemoEventRule[], action: string): DemoEventRule | null {
  const exact = rules.find((r) => !r.match.endsWith(".") && r.match === action);
  if (exact) return exact;
  return rules.filter((r) => r.match.endsWith(".") && action.startsWith(r.match)).sort((a, b) => b.match.length - a.match.length)[0] ?? null;
}

/**
 * The chat id a Simulator scenario gets in a demo run. Run 0 (no set started since the last pnpm db:reset) keeps the scripted id, so
 * today's runs and the e2e suite are unchanged. Every later run gets fresh ids (C-1002, then C-1102, C-1202 ...), so the append-only
 * audit and AI rows of an earlier run never attach to this run's chats.
 */
export function demoChatId(baseChatId: string, run: number): string {
  if (run <= 0) return baseChatId;
  const m = /^C-(\d+)$/.exec(baseChatId);
  return m ? `C-${Number(m[1]) + 100 * run}` : `${baseChatId}-R${run}`;
}
