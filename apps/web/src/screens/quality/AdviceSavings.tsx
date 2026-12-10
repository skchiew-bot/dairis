import type { WaOverview } from "@dairis/contracts";
import { StatusPill } from "../../ui";
import { Unavailable } from "../shared/Parts";
import { savingsOf, savingsView, type SavingsSide } from "./savingsView";

function Side({ s, kind }: { s: SavingsSide; kind: "confirmed" | "estimated" }) {
  return (
    <div className="tile" data-savings={kind} style={kind === "estimated" ? { borderStyle: "dashed" } : undefined}>
      <span className="tile-k">{s.label}</span>
      <strong style={{ fontSize: 22, lineHeight: 1.2, color: "var(--ink)", fontVariantNumeric: "tabular-nums" }}>{s.value}</strong>
      <span style={{ fontWeight: 600, fontSize: 14 }}>{s.messages}</span>
      <span className="tile-note">{s.note}</span>
    </div>
  );
}

/** Savings from Airis Advice: confirmed avoidance and estimated opportunity side by side, never added (docs/behavioral-intelligence.md 5.7). */
export function AdviceSavings({ overview }: { overview: WaOverview }) {
  const split = savingsOf(overview);
  const v = split ? savingsView(split) : null;
  return (
    <section className="q-panel full" aria-label="Savings from Airis Advice" data-advice-savings>
      <h2 style={{ display: "flex", gap: 10, alignItems: "center" }}>Savings from Airis Advice <StatusPill tone="neutral">Simulated</StatusPill></h2>
      {!v && <Unavailable what="The split between confirmed and estimated savings" unavailable />}
      {v && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
            <Side s={v.confirmed} kind="confirmed" />
            <Side s={v.estimated} kind="estimated" />
          </div>
          <span className="caption">{v.caption}</span>
        </>
      )}
    </section>
  );
}
