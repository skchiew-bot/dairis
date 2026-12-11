import type { RefObject } from "react";
import { InterventionKind, type BusinessNumber } from "@dairis/contracts";
import type { z } from "zod";
import { Button, StatusPill, titleCase } from "../../ui";
import { Unavailable } from "../shared/Parts";
import { whenLabel, type Loadable } from "../shared/load";
import { formatCount, formatRm } from "./waFormat";
import type { LogKind, WaLogs } from "./useWaCost";

/** Parts shared by the Simulator and Live WhatsApp Cost views: the logs, the exports and the source pills. Display only. */

export const gate = <T,>(l: Loadable<T>, what: string) =>
  l.state === "ready" || l.data ? null : l.state === "loading" || l.state === "idle" ? <span className="caption">Loading…</span> : <Unavailable what={what} unavailable={l.state === "unavailable"} error={l.error} />;

export const KIND_LABEL = (k: string) => titleCase(k.replace(/_/g, " "));
const TASKS = ["context_analysis", "suggest_reply", "message_check"];

export const Simulated = () => <StatusPill tone="neutral">Simulated</StatusPill>;
export const Live = () => <StatusPill tone="ok">Live</StatusPill>;

type Export = (kind: LogKind | "roi", filters?: Record<string, string>) => Promise<void>;

export function LogsPanel({ w, logRef, months, queues, numbers, onExport, tasks = TASKS }: { w: WaLogs; logRef: RefObject<HTMLElement>; months: Array<{ month: string; monthLabel: string }>; queues: string[]; numbers: Array<z.infer<typeof BusinessNumber>>; onExport: Export; tasks?: string[] }) {
  return (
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
            {months.map((m) => <option key={m.month} value={m.month}>{m.monthLabel}</option>)}
          </select>
        </label>
        {w.log === "interventions" && (
          <>
            <label>Queue
              <select aria-label="Queue" value={w.filters.queue ?? ""} onChange={(e) => w.setFilter("queue", e.target.value)}>
                <option value="">All Queues</option>
                {queues.map((q) => <option key={q} value={q}>{q}</option>)}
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
              {tasks.map((t) => <option key={t} value={t}>{KIND_LABEL(t)}</option>)}
            </select>
          </label>
        )}
        {w.log === "service-messages" && (
          <>
            <label>Business Number
              <select aria-label="Business Number" value={w.filters.numberId ?? ""} onChange={(e) => w.setFilter("numberId", e.target.value)}>
                <option value="">All Numbers</option>
                {numbers.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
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
        <Button variant="secondary" onClick={() => void onExport(w.log, w.filters)} style={{ borderRadius: 999, padding: "0 18px", marginLeft: "auto" }}>Export This Log CSV</Button>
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
  );
}

export function ExportsPanel({ onExport, note, roiLabel }: { onExport: Export; note: string | null; roiLabel: string }) {
  return (
    <section className="q-panel full" aria-label="Exports">
      <h2>Exports</h2>
      <span className="caption">CSV files that open in Excel · Each export is recorded in the audit log</span>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {([["interventions", "Export Interventions"], ["llm-calls", "Export LLM Calls"], ["service-messages", "Export Service Messages"], ["roi", roiLabel]] as [LogKind | "roi", string][]).map(([k, label]) => (
          <Button key={k} variant="secondary" onClick={() => void onExport(k)} style={{ borderRadius: 999, padding: "0 18px" }}>{label}</Button>
        ))}
      </div>
      {note && <span role="status" className="caption">{note}</span>}
    </section>
  );
}

type RowsOf = NonNullable<WaLogs["rows"]["data"]>;
export function LogTable({ log, rows }: { log: LogKind; rows: RowsOf }) {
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
