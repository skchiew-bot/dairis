import { useCallback, useEffect, useState } from "react";
import { getSettingsHistory } from "../../api/client";
import { Button, Card } from "../../ui";
import { historyRows, type HistoryRow } from "./historyView";

/** Settings History: GET /v1/settings/history. Who changed what, with the value before and after. Read only for everyone. */
export function SettingsHistoryCard() {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await getSettingsHistory();
    if (r.ok) { setRows(historyRows(r.data)); setState("ready"); setError(null); }
    else if (r.unavailable) setState("unavailable");
    else { setState("error"); setError(r.error); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <Card title="Settings History" actions={<Button variant="secondary" onClick={() => void load()} style={{ borderRadius: 999, padding: "0 16px", minHeight: 36 }}>Refresh</Button>}>
      <p style={{ margin: 0, fontSize: 14, color: "var(--ink-muted)" }}>The last 20 changes, newest first. Every change is kept in the audit trail.</p>
      {state === "loading" && <p style={{ margin: 0 }}>Loading the history.</p>}
      {state === "unavailable" && <p style={{ margin: 0 }}>The history is not available yet.</p>}
      {state === "error" && <p role="alert" style={{ margin: 0, color: "var(--status-alert-ink)" }}>{error}</p>}
      {state === "ready" && rows?.length === 0 && <p style={{ margin: 0 }}>No settings have been changed yet.</p>}
      {state === "ready" && !!rows?.length && (
        <ol aria-label="Settings changes" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
          {rows.map((r) => (
            <li key={r.id} data-history-row style={{ borderTop: "1px solid var(--line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 14 }}>
                <strong>{r.area}</strong> · {r.who} · <span style={{ color: "var(--ink-muted)" }}>{r.when}</span>
              </span>
              {r.lines.map((l) => <span key={l} style={{ fontSize: 14 }}>{l}</span>)}
              {r.correlationId && <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>Correlation id {r.correlationId}</span>}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
