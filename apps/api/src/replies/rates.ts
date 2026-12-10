import { schema } from "@dairis/db";
import { WhatsAppRateSettings } from "@dairis/contracts";
import type { AppContext } from "../context.js";

/**
 * WhatsApp rates for message optimization savings (docs/behavioral-intelligence.md 5.7): the rate for one service message and the free
 * messages per business number per month. Stored as JSON under "whatsappRates.<key>"; the defaults are whatsapp-cost.yaml's rateRm and
 * freeAllowance. A stored value that fails the contract reads as its default. They price savings and advice only; the seeded cost
 * history keeps the YAML rate it was billed at.
 */
export const RATES_PREFIX = "whatsappRates.";
type Rates = WhatsAppRateSettings;
const KEYS: Array<keyof Rates> = ["ratePerMessageRm", "freePerNumberPerMonth"];

export const ratesDefaults = (ctx: Pick<AppContext, "scenarios">): Rates => ({ ratePerMessageRm: ctx.scenarios.waCost.rateRm, freePerNumberPerMonth: ctx.scenarios.waCost.freeAllowance });

export function readWhatsAppRates(ctx: Pick<AppContext, "db" | "scenarios">): Rates {
  const out: Rates = { ...ratesDefaults(ctx) };
  const rows = new Map(ctx.db.select().from(schema.settings).all().map((r) => [r.key, r.value]));
  for (const key of KEYS) {
    const raw = rows.get(RATES_PREFIX + key);
    if (raw === undefined) continue;
    try {
      const one = WhatsAppRateSettings.shape[key].safeParse(JSON.parse(raw));
      if (one.success) (out as Record<string, number>)[key] = one.data;
    } catch {
      // unreadable: keep the default
    }
  }
  return out;
}

/** Writes the changed keys; returns before and after for the audit row. */
export function writeWhatsAppRates(ctx: Pick<AppContext, "db" | "scenarios">, next: Partial<Rates>): { before: Rates; after: Rates; changed: Array<keyof Rates> } {
  const before = readWhatsAppRates(ctx);
  const changed: Array<keyof Rates> = [];
  for (const key of KEYS) {
    const to = next[key];
    if (to === undefined || to === before[key]) continue;
    const value = JSON.stringify(to);
    ctx.db.insert(schema.settings).values({ key: RATES_PREFIX + key, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
    changed.push(key);
  }
  return { before, after: readWhatsAppRates(ctx), changed };
}
