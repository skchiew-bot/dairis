import type { MonitoringOverview } from "@dairis/contracts";
import { durationWords } from "./monitoringView";
import { otherWaitLabel, pacingAgents, pacingTiles, ratePercent } from "./pacingView";

/** Cooldown Effectiveness (docs/behavioral-intelligence.md 5.3), from MonitoringOverview.pacing and each agent's pacing. */
export function CooldownEffectiveness({ o }: { o: MonitoringOverview }) {
  const tiles = pacingTiles(o.pacing);
  const agents = o.scope === "team" ? pacingAgents(o.agents) : [];
  return (
    <section className="q-panel" aria-label="Cooldown Effectiveness" data-cooldown-effectiveness>
      <h2>Cooldown Effectiveness</h2>
      <span className="caption">Whether agents used the pause after each reply to attend to other customers · Today</span>
      {!tiles && <p className="caption" style={{ margin: 0 }}>No cooldowns yet today.</p>}
      {tiles && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
          {tiles.map((t) => (
            <div key={t.key} className="tile mon-tile" data-pacing={t.key}>
              <span className="tile-k">{t.label}</span>
              <strong className="mon-kpi-value" style={{ fontVariantNumeric: "tabular-nums" }}>{t.value}</strong>
              <span className="tile-note">{t.note}</span>
            </div>
          ))}
        </div>
      )}
      {agents.length > 0 && (
        <div className="wa-scroll">
          <table className="q-tbl wa-tbl mon-tbl">
            <thead>
              <tr>
                <th>Agent</th><th className="q-num">Cooldowns</th><th className="q-num">Used for Other Chats</th><th className="q-num">Served Other Customers</th>
                <th>Other Customers' Wait</th><th className="q-num">Overrides</th><th className="q-num">Essential Bypasses</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr key={a.agentId} data-pacing-agent={a.agentId}>
                  <td><strong>{a.name}</strong><div className="caption">{a.team}</div></td>
                  <td className="q-num">{a.pacing.pauses}</td>
                  <td className="q-num">{a.pacing.pauses > 0 ? `${ratePercent(a.pacing.redirectRate)} · ${a.pacing.redirected}` : "–"}</td>
                  <td className="q-num">{a.pacing.servedOther}</td>
                  <td style={{ fontVariantNumeric: "tabular-nums" }} title={a.pacing.avgOtherWaitAtStartSec ? `Start ${durationWords(a.pacing.avgOtherWaitAtStartSec)} · End ${durationWords(a.pacing.avgOtherWaitAtEndSec)}` : undefined}>{otherWaitLabel(a.pacing)}</td>
                  <td className="q-num">{a.pacing.overrides}</td>
                  <td className="q-num">{a.pacing.essentialBypasses}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
