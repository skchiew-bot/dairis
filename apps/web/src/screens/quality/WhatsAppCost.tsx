import { useRef, useState } from "react";
import { downloadWaCsv } from "../../api/client";
import { useSession } from "../../api/session";
import { Button, StatusPill, type Tone } from "../../ui";
import { Tile } from "../shared/Parts";
import { whenLabel } from "../shared/load";
import { barPercent, formatCount, formatPercent, formatPayback, formatRm, formatSen, formatTokens } from "./waFormat";
import { useWaCost, type LogKind } from "./useWaCost";
import { ExportsPanel, gate, LogsPanel, Simulated } from "./waParts";
import { WhatsAppCostLive } from "./WhatsAppCostLive";

const RECON_TONE: Record<string, Tone> = { matched: "ok", explained_variance: "watch", unexplained_variance: "alert", not_charged: "neutral", invoice_due: "info" };
const PERIOD: Record<string, string> = { baseline: "Baseline", pilot: "Pilot", live: "Live" };

export function WhatsAppCost({ active }: { active: boolean }) {
  // Live (ewallet) sessions get measured Live figures only; the Simulator keeps the simulated history exactly as before.
  const live = useSession()?.world === "ewallet";
  return live ? <WhatsAppCostLive active={active} /> : <SimulatorWhatsAppCost active={active} />;
}

function SimulatorWhatsAppCost({ active }: { active: boolean }) {
  const w = useWaCost(active);
  const logRef = useRef<HTMLElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const ov = w.overview.data;
  const roi = w.roi.data;
  const drill = (d: { log: LogKind; query: Record<string, string> } | null) => {
    if (!d) return;
    w.openLog(d.log, d.query);
    setTimeout(() => logRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 50);
  };
  const exportCsv = async (kind: LogKind | "roi", filters: Record<string, string> = {}) => {
    const r = await downloadWaCsv(kind, filters);
    setNote(r.ok ? `Exported ${kind}.csv` : r.error ?? "The export did not finish.");
  };
  const allowance = ov?.freeAllowance ?? 1000;
  const scale = Math.max(allowance * 1.5, ...(ov?.months.flatMap((m) => m.byNumber.map((b) => b.serviceMessages)) ?? [0]));

  return (
    <div className="q-grid" data-tab="whatsapp-cost">
      <section className="q-panel full" aria-label="Overview by Period">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ display: "flex", gap: 10, alignItems: "center" }}>Overview by Period <Simulated /></h2>
          <div className="wa-filters">
            <label>Team or Queue
              <select aria-label="Team or Queue" value={w.queue} onChange={(e) => w.setQueue(e.target.value)}>
                <option value="">All Queues</option>
                {ov?.queues.map((q) => <option key={q} value={q}>{q}</option>)}
              </select>
            </label>
          </div>
        </div>
        <span className="caption">Simulated history and today's demo chats · Rate {ov ? formatSen(ov.rateRm) : ""} per service message · {ov ? formatCount(ov.freeAllowance) : ""} free per business number each month</span>
        {gate(w.overview, "The overview")}
        {ov && (
          <>
            <div className="wa-scroll">
              <table className="q-tbl wa-tbl">
                <thead><tr><th>Month</th><th>Period</th><th className="q-num">Conversations</th><th className="q-num">Replies per Conversation</th><th className="q-num">Avoidable Reply Rate</th><th className="q-num">Service Messages</th><th className="q-num">Messages Avoided</th><th className="q-num">Meta Cost</th><th className="q-num">LLM Calls</th><th className="q-num">Tokens (In · Out · Cached)</th><th className="q-num">LLM Cost per Conversation</th><th className="q-num">Net Saving</th></tr></thead>
                <tbody>
                  {ov.months.map((m) => (
                    <tr key={m.month} data-month={m.month}>
                      <td><strong>{m.monthLabel}</strong></td>
                      <td><StatusPill tone={m.period === "live" ? "ok" : m.period === "pilot" ? "info" : "neutral"}>{PERIOD[m.period]}</StatusPill></td>
                      <td className="q-num">{formatCount(m.conversations)}</td>
                      <td className="q-num">{m.repliesPerConversation.toFixed(2)}</td>
                      <td className="q-num">{formatPercent(m.avoidableRate)}</td>
                      <td className="q-num">{formatCount(m.serviceMessages)}</td>
                      <td className="q-num">{formatCount(m.messagesAvoided)}</td>
                      <td className="q-num">{formatRm(m.metaCostRm)}</td>
                      <td className="q-num">{formatCount(m.llm.calls)}</td>
                      <td className="q-num">{formatTokens(m.llm.tokensIn)} · {formatTokens(m.llm.tokensOut)} · {formatTokens(m.llm.tokensCached)}</td>
                      <td className="q-num">{formatRm(m.llm.costPerConversationRm, 4)}</td>
                      <td className="q-num"><strong>{formatRm(m.netSavingRm)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3>Service Messages per Number Against the Free Allowance</h3>
            <div role="img" aria-label={`Service messages per business number each month against the free allowance of ${formatCount(allowance)}. The table below has the same figures.`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {ov.months.flatMap((m) => m.byNumber.map((b) => {
                const free = Math.min(b.serviceMessages, allowance);
                const over = Math.max(0, b.serviceMessages - allowance);
                const name = ov.numbers.find((n) => n.id === b.numberId)?.name ?? b.numberId;
                return (
                  <div key={`${m.month}-${b.numberId}`} className="wa-row" data-bar={`${m.month}-${b.numberId}`}
                    title={`${m.monthLabel} · ${name}: ${formatCount(b.serviceMessages)} service messages, ${formatCount(b.charged)} charged`}>
                    <span><strong>{m.monthLabel}</strong> · {name}</span>
                    <span className="wa-bar" aria-hidden="true">
                      <span className="wa-seg-free" style={{ width: `${barPercent(free, scale)}%`, minWidth: free > 0 ? 3 : 0 }} />
                      {over > 0 && <span className={b.chargingActive ? "wa-seg-charged" : "wa-seg-uncharged"} style={{ width: `${barPercent(over, scale)}%` }} />}
                      <span className="wa-mark" style={{ left: `${barPercent(allowance, scale)}%` }} />
                    </span>
                    <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatCount(b.serviceMessages)} total · {formatCount(b.freeUsed)} free · {b.chargingActive ? `${formatCount(b.charged)} charged` : "Not charged"}</span>
                  </div>
                );
              }))}
              <span className="caption" style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center" }}>
                <span><span aria-hidden="true" style={{ display: "inline-block", width: 12, height: 12, background: "var(--purple)", borderRadius: 3, marginRight: 6, verticalAlign: "middle" }} />Free service messages</span>
                <span><span aria-hidden="true" style={{ display: "inline-block", width: 12, height: 12, background: "#3B2A99", borderRadius: 3, marginRight: 6, verticalAlign: "middle" }} />Charged service messages</span>
                <span><span aria-hidden="true" style={{ display: "inline-block", width: 12, height: 12, background: "#B9ADEB", borderRadius: 3, marginRight: 6, verticalAlign: "middle" }} />Over the allowance, not charged (before 1 Oct 2026)</span>
                <span><span aria-hidden="true" style={{ display: "inline-block", height: 12, borderLeft: "2px dashed var(--ink)", marginRight: 6, verticalAlign: "middle" }} />{formatCount(allowance)} free allowance</span>
              </span>
            </div>
            <details>
              <summary style={{ fontWeight: 600, cursor: "pointer" }}>Show Figures as a Table</summary>
              <div className="wa-scroll">
                <table className="q-tbl wa-tbl">
                  <thead><tr><th>Month</th><th>Business Number</th><th className="q-num">Service Messages</th><th className="q-num">Free Used</th><th className="q-num">Charged</th><th className="q-num">Meta Cost</th></tr></thead>
                  <tbody>
                    {ov.months.flatMap((m) => m.byNumber.map((b) => (
                      <tr key={`${m.month}-${b.numberId}`}><td>{m.monthLabel}</td><td>{ov.numbers.find((n) => n.id === b.numberId)?.name ?? b.numberId}</td><td className="q-num">{formatCount(b.serviceMessages)}</td><td className="q-num">{formatCount(b.freeUsed)}</td><td className="q-num">{formatCount(b.charged)}</td><td className="q-num">{formatRm(b.metaCostRm)}</td></tr>
                    )))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </section>

      <section className="q-panel full" aria-label="ROI Report">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ display: "flex", gap: 10, alignItems: "center" }}>ROI Report <Simulated /></h2>
          <Button variant="secondary" onClick={() => void exportCsv("roi")} style={{ borderRadius: 999, padding: "0 18px" }}>Export ROI CSV</Button>
        </div>
        {gate(w.roi, "The ROI report")}
        {roi && (
          <>
            <span className="caption">{roi.formula}</span>
            <div className="wa-scroll">
              <table className="q-tbl wa-tbl">
                <thead><tr><th>Line</th><th className="q-num">Value</th><th>Log Rows Behind It</th></tr></thead>
                <tbody>
                  {roi.lines.map((l) => (
                    <tr key={l.key} data-roi={l.key}>
                      <td>{l.label}</td>
                      <td className="q-num"><strong>{l.valueLabel}</strong></td>
                      <td>{l.drill ? <Button variant="secondary" onClick={() => drill(l.drill)} aria-label={`View Log Rows for ${l.label}`} style={{ minHeight: 34, borderRadius: 999, padding: "0 14px" }}>View Rows</Button> : <span className="caption">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3>By Month</h3>
            <div className="wa-scroll">
              <table className="q-tbl wa-tbl">
                <thead><tr><th>Month</th><th className="q-num">Messages Avoided</th><th className="q-num">Meta Saving</th><th className="q-num">LLM Spend</th><th className="q-num">Running Cost</th><th className="q-num">Net</th></tr></thead>
                <tbody>{roi.monthly.map((m) => <tr key={m.month}><td>{m.monthLabel}</td><td className="q-num">{formatCount(m.messagesAvoided)}</td><td className="q-num">{formatRm(m.metaSavingRm)}</td><td className="q-num">{formatRm(m.llmSpendRm)}</td><td className="q-num">{formatRm(m.runningCostRm)}</td><td className="q-num"><strong>{formatRm(m.netRm)}</strong></td></tr>)}</tbody>
              </table>
            </div>
            <div className="wa-tiles">
              <Tile label="Payback" value={formatPayback(roi.paybackMonths)} note={`${roi.fromMonth} to ${roi.toMonth}`} />
            </div>
          </>
        )}
      </section>

      <section className="q-panel full" aria-label="Locked Baseline">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h2>Baseline</h2>
          {w.baseline.data && <StatusPill tone="ok">Locked</StatusPill>}
        </div>
        {gate(w.baseline, "The baseline")}
        {w.baseline.data && (() => {
          const b = w.baseline.data;
          return (
            <>
              <span className="caption">Months {b.months.join(" and ")} · Locked {whenLabel(b.lockedAt)} by {b.lockedBy}</span>
              <div><strong>Method</strong><div style={{ fontSize: 14 }}>{b.method.definition}</div></div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>{b.method.rules.map((r) => <li key={r.rule}>{r.description}</li>)}</ul>
              <div><strong>Phrase Lists Hash</strong><div className="wa-mono">{b.method.phraseListsSha256}</div></div>
              <div><strong>Baseline Hash (SHA-256)</strong><div className="wa-mono" data-hash="baseline">{b.sha256}</div></div>
              <div className="wa-scroll">
                <table className="q-tbl wa-tbl">
                  <thead><tr><th>Month</th><th>Number</th><th className="q-num">Conversations</th><th className="q-num">Service Messages</th><th className="q-num">Avoidable Replies</th><th className="q-num">Charged</th><th className="q-num">Potential Saving</th></tr></thead>
                  <tbody>{b.figures.map((f) => <tr key={`${f.month}-${f.numberId}`}><td>{f.month}</td><td>{f.numberId}</td><td className="q-num">{formatCount(f.conversations)}</td><td className="q-num">{formatCount(f.serviceMessages)}</td><td className="q-num">{formatCount(f.avoidableReplies)}</td><td className="q-num">{formatCount(f.charged)}</td><td className="q-num">{formatRm(f.potentialSavingRm)}</td></tr>)}</tbody>
                </table>
              </div>
            </>
          );
        })()}
      </section>

      <section className="q-panel full" aria-label="Reconciliation">
        <h2 style={{ display: "flex", gap: 10, alignItems: "center" }}>Reconciliation <Simulated /></h2>
        <span className="caption">Our charged count against the simulated invoice from the business solution provider</span>
        {gate(w.recon, "The reconciliation")}
        {w.recon.data && (
          <div className="wa-scroll">
            <table className="q-tbl wa-tbl">
              <thead><tr><th>Month</th><th>Number</th><th className="q-num">Counted</th><th className="q-num">Billed</th><th>Invoice</th><th className="q-num">Variance</th><th>Status</th></tr></thead>
              <tbody>
                {w.recon.data.rows.map((r) => (
                  <tr key={`${r.month}-${r.numberId}`} data-recon={`${r.month}-${r.numberId}`}>
                    <td>{r.monthLabel}</td><td>{r.numberId}</td><td className="q-num">{formatCount(r.counted)}</td>
                    <td className="q-num">{r.billed === null ? "–" : formatCount(r.billed)}</td>
                    <td>{r.invoiceNo ?? "–"}</td>
                    <td className="q-num">{r.variance === null ? "–" : r.variance > 0 ? `+${r.variance}` : r.variance}</td>
                    <td className="wrap"><StatusPill tone={RECON_TONE[r.status] ?? "neutral"}>{r.statusLabel}</StatusPill>{r.note && <div className="caption" style={{ whiteSpace: "normal" }}>{r.note}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <LogsPanel w={w} logRef={logRef} months={ov?.months ?? []} queues={ov?.queues ?? []} numbers={ov?.numbers ?? []} onExport={exportCsv} />
      <ExportsPanel onExport={exportCsv} note={note} roiLabel="Export ROI" />
    </div>
  );
}
