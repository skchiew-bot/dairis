import { useRef, useState } from "react";
import { downloadWaCsv } from "../../api/client";
import { Button, StatusPill } from "../../ui";
import { formatCount, formatPercent, formatRm, formatSen, formatTokens } from "./waFormat";
import { useWaCostLive, type LogKind } from "./useWaCost";
import { ExportsPanel, gate, LogsPanel } from "./waParts";
import { WA_LIVE_COPY as C } from "./waLiveCopy";

/** Every Live (ewallet) LLM task that runs on the agent's side of a chat. The customer side is played by the model and is not WhatsApp cost. */
const LIVE_TASKS = ["message_check", "suggest_reply", "emotion", "abuse_detect", "case_check", "handover_summary", "articulate"];

const Measured = () => <StatusPill tone="ok">{C.measuredPill}</StatusPill>;

/**
 * WhatsApp Cost in a Live session (docs/live-ewallet.md "WhatsApp Cost"). Every figure is measured from Live chats by the API;
 * there is no simulated history, no baseline and no invoice, and the copy says so. React only lays the figures out.
 */
export function WhatsAppCostLive({ active }: { active: boolean }) {
  const w = useWaCostLive(active);
  const logRef = useRef<HTMLElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const ov = w.overview.data;
  const spend = w.spend.data;
  const drill = (d: { log: LogKind; query: Record<string, string> } | null) => {
    if (!d) return;
    w.openLog(d.log, d.query);
    setTimeout(() => logRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 50);
  };
  const exportCsv = async (kind: LogKind | "roi", filters: Record<string, string> = {}) => {
    const r = await downloadWaCsv(kind, filters, "whatsapp-cost-live");
    setNote(r.ok ? `Exported live-${kind}.csv` : r.error ?? "The export did not finish.");
  };

  return (
    <div className="q-grid" data-tab="whatsapp-cost" data-world="ewallet">
      <section className="q-panel full" aria-label={C.overviewHeading}>
        <h2 style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>{C.overviewHeading} <Measured /></h2>
        {ov && <span className="caption">{ov.source} Rate {formatSen(ov.rateRm)} per service message · {formatCount(ov.freeAllowance)} free per business number each month.</span>}
        {gate(w.overview, "The overview")}
        {ov && ov.months.length === 0 && <p className="caption" data-empty="overview">{ov.empty}</p>}
        {ov && ov.months.length > 0 && (
          <div className="wa-scroll">
            <table className="q-tbl wa-tbl">
              <thead><tr>{C.overviewHead.map((h, i) => <th key={h} className={i > 1 ? "q-num" : undefined}>{h}</th>)}</tr></thead>
              <tbody>
                {ov.months.map((m) => (
                  <tr key={m.month} data-month={m.month}>
                    <td><strong>{m.monthLabel}</strong></td>
                    <td>{ov.numbers[0]?.name ?? "–"}</td>
                    <td className="q-num">{formatCount(m.conversations)}</td>
                    <td className="q-num">{m.repliesPerConversation.toFixed(2)}</td>
                    <td className="q-num">{formatPercent(m.avoidableRate)}</td>
                    <td className="q-num">{formatCount(m.serviceMessages)}</td>
                    <td className="q-num">{formatCount(m.messagesAvoided)}</td>
                    <td className="q-num">{formatCount(m.freeUsed)} of {formatCount(m.freeAllowance)}</td>
                    <td className="q-num">{m.chargingActive ? formatCount(m.charged) : C.notCharged}</td>
                    <td className="q-num">{formatRm(m.metaCostRm)}</td>
                    <td className="q-num">{formatCount(m.llm.calls)}</td>
                    <td className="q-num">{formatTokens(m.llm.tokensIn)} · {formatTokens(m.llm.tokensOut)} · {formatTokens(m.llm.tokensCached)}</td>
                    <td className="q-num">{formatRm(m.llm.costPerConversationRm, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="q-panel full" aria-label={C.spendHeading}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ display: "flex", gap: 10, alignItems: "center" }}>{C.spendHeading} <Measured /></h2>
          <Button variant="secondary" onClick={() => void exportCsv("roi")} style={{ borderRadius: 999, padding: "0 18px" }}>{C.exportSpend}</Button>
        </div>
        {gate(w.spend, "The measured spend")}
        {spend && (
          <>
            <span className="caption">{spend.note}</span>
            <div className="wa-scroll">
              <table className="q-tbl wa-tbl">
                <thead><tr><th>{C.spendHead[0]}</th><th className="q-num">{C.spendHead[1]}</th><th>{C.spendHead[2]}</th></tr></thead>
                <tbody>
                  {spend.lines.map((l) => (
                    <tr key={l.key} data-spend={l.key}>
                      <td>{l.label}</td>
                      <td className="q-num"><strong>{l.valueLabel}</strong></td>
                      <td>{l.drill ? <Button variant="secondary" onClick={() => drill(l.drill)} aria-label={`View Log Rows for ${l.label}`} style={{ minHeight: 34, borderRadius: 999, padding: "0 14px" }}>{C.viewRows}</Button> : <span className="caption">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="q-panel full" aria-label={C.baselineHeading}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h2>{C.baselineHeading}</h2>
          {w.baseline.data && <StatusPill tone="neutral">{C.noBaselinePill}</StatusPill>}
        </div>
        {gate(w.baseline, "The baseline")}
        {w.baseline.data && <span className="caption" data-empty="baseline">{w.baseline.data.note}</span>}
      </section>

      <section className="q-panel full" aria-label={C.reconHeading}>
        <h2 style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>{C.reconHeading} <Measured /></h2>
        {gate(w.recon, "The reconciliation")}
        {w.recon.data && (
          <>
            <span className="caption">{w.recon.data.note}</span>
            {w.recon.data.rows.length === 0 ? <span className="caption">{C.reconEmpty}</span> : (
              <div className="wa-scroll">
                <table className="q-tbl wa-tbl">
                  <thead><tr>{C.reconHead.map((h, i) => <th key={h} className={i === 2 || i === 3 ? "q-num" : undefined}>{h}</th>)}</tr></thead>
                  <tbody>
                    {w.recon.data.rows.map((r) => (
                      <tr key={`${r.month}-${r.numberId}`} data-recon={`${r.month}-${r.numberId}`}>
                        <td>{r.monthLabel}</td><td>{r.numberId}</td><td className="q-num">{formatCount(r.counted)}</td><td className="q-num">{formatRm(r.countedRm)}</td>
                        <td><StatusPill tone="neutral">{r.statusLabel}</StatusPill></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <LogsPanel w={w} logRef={logRef} months={ov?.months ?? []} queues={ov?.queues ?? []} numbers={ov?.numbers ?? []} onExport={exportCsv} tasks={LIVE_TASKS} />
      <ExportsPanel onExport={exportCsv} note={note} roiLabel={C.exportSpendShort} />
    </div>
  );
}
