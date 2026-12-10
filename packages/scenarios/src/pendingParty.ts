import { z } from "zod";
import { isSentenceCase, isTitleCase } from "./agentActivity.js";

/**
 * pending-party.yaml (docs/behavioral-intelligence.md 5.4): the phrases that tell Airis an agent's reply leaves the customer waiting
 * on another team (internal) or on an outside party such as a courier, bank or technician (external).
 */

const Title = z.string().min(1).refine(isTitleCase, (s) => ({ message: `"${s}" must be in Title Case` }));
const Note = z.string().trim().min(1).max(80).refine(isSentenceCase, (s) => ({ message: `"${s}" must be in sentence case, starting with a capital` }));
const Phrase = z.object({ phrase: z.string().trim().min(6).max(80), note: Note.optional() }).strict();
const Party = z.object({ label: Title, defaultNote: Note, phrases: z.array(Phrase).min(1) }).strict();

export const PendingPartyFile = z.object({ internal: Party, external: Party }).strict();
export type PendingPartyFile = z.infer<typeof PendingPartyFile>;
export type DependencyParty = keyof PendingPartyFile;

/** Curly quotes and dashes folded, case folded, spaces collapsed, so "I’ll check with our Billing  team" matches. */
const fold = (s: string) => s.replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/\s+/g, " ").toLowerCase();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Problems a schema cannot see: the same phrase twice, or in both lists. One line per problem. */
export function pendingPartyIssues(file: PendingPartyFile): string[] {
  const seen = new Map<string, string>();
  const out: string[] = [];
  for (const party of ["internal", "external"] as const)
    for (const p of file[party].phrases) {
      const k = fold(p.phrase);
      const prev = seen.get(k);
      if (prev) out.push(`"${p.phrase}" is listed twice (${prev} and ${party})`);
      else seen.set(k, party);
    }
  return out;
}

export interface PendingPartyMatch {
  party: DependencyParty;
  /** The phrase as written in the YAML. */
  phrase: string;
  /** Who is being waited on: the phrase's note, else the party's default note. */
  note: string;
}

/**
 * The dependency an agent's message announces, or null. Whole words only (so "the bank will" does not match "the bank willow").
 * The phrase that starts earliest in the text wins; on a tie, internal before external. Pure.
 */
export function detectPendingParty(file: PendingPartyFile, text: string): PendingPartyMatch | null {
  const f = fold(text);
  let best: (PendingPartyMatch & { index: number }) | null = null;
  for (const party of ["internal", "external"] as const)
    for (const p of file[party].phrases) {
      const m = new RegExp(`(^|[^a-z0-9])${escape(fold(p.phrase))}(?![a-z0-9])`).exec(f);
      if (!m) continue;
      const index = m.index + m[1].length;
      if (!best || index < best.index) best = { party, phrase: p.phrase, note: p.note ?? file[party].defaultNote, index };
    }
  return best ? { party: best.party, phrase: best.phrase, note: best.note } : null;
}
