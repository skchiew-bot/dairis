import type { MonitoringOverview } from "@dairis/contracts";
import { assistTiles } from "./assistView";

/** Airis Help Offers (docs/behavioral-intelligence.md 5.8), from MonitoringOverview.assist. */
export function AssistOffers({ o }: { o: MonitoringOverview }) {
  const tiles = assistTiles(o.assist);
  return (
    <section className="q-panel" aria-label="Airis Help Offers" data-assist-offers>
      <h2>Airis Help Offers</h2>
      <span className="caption">Help Airis offered when an agent seemed to struggle, and what the agent did with it · Today</span>
      {!tiles && <p className="caption" style={{ margin: 0 }}>No help offered yet today.</p>}
      {tiles && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
          {tiles.map((t) => (
            <div key={t.key} className="tile mon-tile" data-assist={t.key}>
              <span className="tile-k">{t.label}</span>
              <strong className="mon-kpi-value" style={{ fontVariantNumeric: "tabular-nums" }}>{t.value}</strong>
              <span className="tile-note">{t.note}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
