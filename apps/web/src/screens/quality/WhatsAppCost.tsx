import { useRef, useState } from "react";
import { InterventionKind } from "@dairis/contracts";
import { downloadWaCsv } from "../../api/client";
import { Button, StatusPill, titleCase, type Tone } from "../../ui";
import { Tile, Unavailable } from "../shared/Parts";
import { whenLabel, type Loadable } from "../shared/load";
import { barPercent, formatCount, formatPercent, formatPayback, formatRm, formatSen, formatTokens } from "./waFormat";
import { useWaCost, type LogKind } from "./useWaCost";
import { AdviceSavings } from "./AdviceSavings";

const gate = <T,>(l: Loadable<T>, what: string) =>
  l.state === "ready" || l.data ? null : l.state === "loading" || l.state === "idle" ? <span className="caption">Loading…</span> : <Unavailable what={what} unavailable={l.state === "unavailable"} error={l.error} />;

const RECON_TONE: Record<string, Tone> = { matched: "ok", explained_variance: "watch", unexplained_variance: "alert", not_charged: "neutral", invoice_due: "info" };
const PERIOD: Record<string, string> = { baseline: "Baseline", pilot: "Pilot", live: "Live" };
const KIND_LABEL = (k: string) => titleCase(k.replace(/_/g, " "));
const TASKS = ["context_analysis", "suggest_reply", "message_check"];

const Simulated = () => <StatusPill tone="neutral">Simulated</StatusPill>;
const Live = () => <StatusPill tone="ok">Live</StatusPill>;

export function WhatsAppCost({ active }: { active: boolean }) {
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

      {ov && <AdviceSavings overview={ov} />}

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

      <section className="q-panel full" aria-label="Logs" ref={logRef}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2>Logs</h2>
          <div role="tablist" aria-label="Log" style={{ display: "flex", gap: 6 }}>
            {([["interventions", "Intervention Log"], ["llm-calls", "LLM Call Log"], ["service-messages", "Service Message Log"]] as [LogKind, string][]).map(([k, label]) => (
              <button key={k} role="tab" type="button" aria-selected={w.log === k} onClick={() => w.openLog(k)}
                style={{ minHeight: 40, padding: "0 16px", border: "1.5px solid var(--purple)", borderRadius: 999, fontSize: 15, fontWeight: 600, background: w.log === k ? "var(--purple)" : "#fff", color: w.log === k ? "#fff" : "var(--purple)" }}>{label}</button>
            ))}
          </div>
        </div>
        <div className="wa-filters">
          <label>Month
            <select aria-label="Month" value={w.filters.month ?? ""} onChange={(e) => w.setFilter("month", e.target.value)}>
              <option value="">All Months</option>
              {ov?.months.map((m) => <option key={m.month} value={m.month}>{m.monthLabel}</option>)}
            </select>
          </label>
          {w.log === "interventions" && (
            <>
              <label>Queue
                <select aria-label="Queue" value={w.filters.queue ?? ""} onChange={(e) => w.setFilter("queue", e.target.value)}>
                  <option value="">All Queues</option>
                  {ov?.queues.map((q) => <option key={q} value={q}>{q}</option>)}
                </select>
              </label>
              <label>Kind
                <select aria-label="Kind" value={w.filters.kind ?? ""} onChange={(e) => w.setFilter("kind", e.target.value)}>
                  <option value="">All Kinds</option>
                  {InterventionKind.options.map((k) => <option key={k} value={k}>{KIND_LABEL(k)}</option>)}
                </select>
              </label>
            </>
          )}
          {w.log === "llm-calls" && (
            <label>Task
              <select aria-label="Task" value={w.filters.task ?? ""} onChange={(e) => w.setFilter("task", e.target.value)}>
                <option value="">All Tasks</option>
                {TASKS.map((t) => <option key={t} value={t}>{KIND_LABEL(t)}</option>)}
              </select>
            </label>
          )}
          {w.log === "service-messages" && (
            <>
              <label>Business Number
                <select aria-label="Business Number" value={w.filters.numberId ?? ""} onChange={(e) => w.setFilter("numberId", e.target.value)}>
                  <option value="">All Numbers</option>
                  {ov?.numbers.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                </select>
              </label>
              <label>Avoidable
                <select aria-label="Avoidable" value={w.filters.avoidable ?? ""} onChange={(e) => w.setFilter("avoidable", e.target.value)}>
                  <option value="">All Messages</option><option value="true">Avoidable Only</option><option value="false">Not Avoidable</option>
                </select>
              </label>
            </>
          )}
          {(w.filters.chatId) && <StatusPill tone="info">{`Chat ${w.filters.chatId}`}</StatusPill>}
          {Object.keys(w.filters).length > 0 && <Button variant="ghost" onClick={() => w.openLog(w.log)} style={{ minHeight: 40 }}>Clear Filters</Button>}
          <Button variant="secondary" onClick={() => void exportCsv(w.log, w.filters)} style={{ borderRadius: 999, padding: "0 18px", marginLeft: "auto" }}>Export This Log CSV</Button>
        </div>
        {gate(w.rows, "The log")}
        {w.rows.data && <LogTable log={w.log} rows={w.rows.data} />}
        {w.rows.data && (
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <Button variant="secondary" disabled={w.page <= 1} onClick={() => w.setPage(w.page - 1)} style={{ borderRadius: 999, padding: "0 16px" }}>Previous</Button>
            <span role="status" className="caption">Page {w.rows.data.page} of {Math.max(1, Math.ceil(w.rows.data.total / w.rows.data.pageSize))} · {formatCount(w.rows.data.total)} rows</span>
            <Button variant="secondary" disabled={w.page >= Math.ceil(w.rows.data.total / w.rows.data.pageSize)} onClick={() => w.setPage(w.page + 1)} style={{ borderRadius: 999, padding: "0 16px" }}>Next</Button>
          </div>
        )}
      </section>

      <section className="q-panel full" aria-label="Exports">
        <h2>Exports</h2>
        <span className="caption">CSV files that open in Excel · Each export is recorded in the audit log</span>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {([["interventions", "Export Interventions"], ["llm-calls", "Export LLM Calls"], ["service-messages", "Export Service Messages"], ["roi", "Export ROI"]] as [LogKind | "roi", string][]).map(([k, label]) => (
            <Button key={k} variant="secondary" onClick={() => void exportCsv(k)} style={{ borderRadius: 999, padding: "0 18px" }}>{label}</Button>
          ))}
        </div>
        {note && <span role="status" className="caption">{note}</span>}
      </section>
    </div>
  );
}

type RowsOf = NonNullable<ReturnType<typeof useWaCost>["rows"]["data"]>;
function LogTable({ log, rows }: { log: LogKind; rows: RowsOf }) {
  if (rows.items.length === 0) return <span className="caption">No rows match these filters.</span>;
  if (log === "interventions") {
    return (
      <div className="wa-scroll">
        <table className="q-tbl wa-tbl" aria-label="Intervention Log">
          <thead><tr><th>When</th><th>Chat</th><th>Queue</th><th>Kind</th><th>Rule</th><th>Original Replies</th><th>Final Text</th><th className="q-num">Avoided</th><th>Source</th></tr></thead>
          <tbody>
            {(rows.items as { id: string; at: string; chatId: string; queue: string; kind: string; rule: string | null; originals: string[]; finalText: string | null; messagesAvoided: number; live: boolean }[]).map((i) => (
              <tr key={i.id} data-live={i.live}>
                <td>{whenLabel(i.at)}</td><td className="wa-mono">{i.chatId}</td><td>{i.queue}</td><td>{KIND_LABEL(i.kind)}</td><td>{i.rule ? KIND_LABEL(i.rule) : "–"}</td>
                <td className="wrap">{i.originals.join(" | ")}</td><td className="wrap">{i.finalText ?? "–"}</td><td className="q-num">{i.messagesAvoided}</td><td>{i.live ? <Live /> : <Simulated />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (log === "llm-calls") {
    return (
      <div className="wa-scroll">
        <table className="q-tbl wa-tbl" aria-label="LLM Call Log">
          <thead><tr><th>When</th><th>Chat</th><th>Task</th><th>Model</th><th className="q-num">Tokens In</th><th className="q-num">Tokens Out</th><th className="q-num">Cached</th><th className="q-num">Full History (Est.)</th><th>Cache Hit</th><th className="q-num">Cost</th><th>Source</th></tr></thead>
          <tbody>
            {(rows.items as { id: string; at: string; chatId: string | null; task: string; model: string; tokensIn: number; tokensOut: number; tokensCached: number; fullHistoryTokensEst: number | null; cacheHit: boolean; costRm: number; live: boolean }[]).map((c) => (
              <tr key={c.id} data-live={c.live}>
                <td>{whenLabel(c.at)}</td><td className="wa-mono">{c.chatId ?? "–"}</td><td>{KIND_LABEL(c.task)}</td><td>{c.model}</td>
                <td className="q-num">{formatCount(c.tokensIn)}</td><td className="q-num">{formatCount(c.tokensOut)}</td><td className="q-num">{formatCount(c.tokensCached)}</td>
                <td className="q-num">{c.fullHistoryTokensEst === null ? "–" : formatCount(c.fullHistoryTokensEst)}</td><td>{c.cacheHit ? "Yes" : "No"}</td><td className="q-num">{formatRm(c.costRm)}</td>
                <td>{c.live ? <Live /> : <Simulated />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="wa-scroll">
      <table className="q-tbl wa-tbl" aria-label="Service Message Log">
        <thead><tr><th>When</th><th>Number</th><th>Queue</th><th>Conversation</th><th>Sender</th><th>Text</th><th>Avoidable Rule</th><th>Charged</th></tr></thead>
        <tbody>
          {(rows.items as { id: string; at: string; numberId: string; queue: string; conversationId: string; sender: string; text: string; avoidableRule: string | null; charged: boolean }[]).map((m) => (
            <tr key={m.id}><td>{whenLabel(m.at)}</td><td>{m.numberId}</td><td>{m.queue}</td><td className="wa-mono">{m.conversationId}</td><td>{titleCase(m.sender)}</td><td className="wrap">{m.text}</td><td>{m.avoidableRule ? KIND_LABEL(m.avoidableRule) : "–"}</td><td>{m.charged ? "Yes" : "No"}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
