import { useEffect, useState, type CSSProperties } from "react";
import type { ReplyConsolidationSettings } from "@dairis/contracts";
import { getReplyConsolidation, putReplyConsolidation } from "../../api/client";
import { Button, Card, Toggle } from "../../ui";

type NumKey = "holdSeconds" | "waitingNoteMaxHoldSeconds" | "debounceSeconds" | "retentionDays" | "devCostRm" | "runningCostRmPerMonth";
const FIELDS: { key: NumKey; label: string; hint: string; step: number }[] = [
  { key: "holdSeconds", label: "Hold Timer (Seconds)", hint: "How long a reply waits for the next one before it goes out. From 3 to 30.", step: 1 },
  { key: "waitingNoteMaxHoldSeconds", label: "Waiting Note Maximum Hold (Seconds)", hint: "A held waiting note goes out alone after this time. From 10 to 60.", step: 1 },
  { key: "debounceSeconds", label: "Send Debounce (Seconds)", hint: "The same text sent again within this time changes nothing. From 1 to 5.", step: 1 },
  { key: "retentionDays", label: "Log Retention (Days)", hint: "Log rows are kept this long and cannot be changed or deleted before it.", step: 1 },
  { key: "devCostRm", label: "Development Cost (RM)", hint: "One-off cost used by the ROI report.", step: 100 },
  { key: "runningCostRmPerMonth", label: "Monthly Running Cost (RM)", hint: "Monthly cost used by the ROI report.", step: 10 },
];
const input: CSSProperties = { width: 120, minHeight: 40, boxSizing: "border-box", border: "1.5px solid var(--ink)", borderRadius: 9, padding: "0 10px", fontSize: 15, fontFamily: "inherit", color: "var(--ink)", background: "#fff" };

type Form = { greetingMode: "warn" | "block"; nums: Record<NumKey, string>; exceptions: { kind: string; label: string; enabled: boolean; patterns: string }[]; queues: { queue: string; enabled: boolean }[] };

const toForm = (s: ReplyConsolidationSettings): Form => ({
  greetingMode: s.greetingMode,
  nums: Object.fromEntries(FIELDS.map((f) => [f.key, String(s[f.key])])) as Record<NumKey, string>,
  exceptions: s.exceptions.map((e) => ({ kind: e.kind, label: e.label, enabled: e.enabled, patterns: e.patterns.join("\n") })),
  queues: s.queues.map((q) => ({ ...q })),
});

/** Reply Consolidation card: GET and PUT /v1/settings/reply-consolidation. The API validates; its 400 message is shown as it is. readOnly: the values show, nothing can be changed. */
export function ReplyConsolidation({ readOnly = false }: { readOnly?: boolean }) {
  const [saved, setSaved] = useState<ReplyConsolidationSettings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void getReplyConsolidation().then((r) => { if (!live) return; if (r.ok) { setSaved(r.data); setForm(toForm(r.data)); setState("ready"); } else setState("unavailable"); });
    return () => { live = false; };
  }, []);

  const save = async () => {
    if (!saved || !form || readOnly) return;
    setBusy(true); setError(null); setNote(null);
    const body: Record<string, unknown> = { greetingMode: form.greetingMode };
    for (const f of FIELDS) body[f.key] = form.nums[f.key].trim() === "" ? Number.NaN : Number(form.nums[f.key]);
    body.exceptions = form.exceptions.map((e) => ({ kind: e.kind, label: e.label, enabled: e.enabled, patterns: e.patterns.split("\n").map((p) => p.trim()).filter(Boolean) }));
    body.queues = form.queues;
    const r = await putReplyConsolidation(body as Partial<ReplyConsolidationSettings>);
    setBusy(false);
    if (r.ok) { setSaved(r.data); setForm(toForm(r.data)); setNote("Saved. New settings apply from the next send."); }
    else setError(r.error);
  };

  return (
    <Card title="Reply Consolidation">
      {state === "loading" && <p style={{ margin: 0 }}>Loading the reply consolidation settings.</p>}
      {state === "unavailable" && <p style={{ margin: 0 }}>The reply consolidation settings are not available yet.</p>}
      {state === "ready" && form && (
        <form noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 14 }}>Holds and merges the replies an agent sends to a WhatsApp customer, so the customer gets one message · Administrator setting</p>

          <fieldset style={{ border: 0, margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <legend style={{ fontWeight: 700, padding: 0, marginBottom: 4 }}>Greeting-Only Mode</legend>
            <div role="radiogroup" aria-label="Greeting-Only Mode" style={{ display: "flex", gap: 8 }}>
              {(["warn", "block"] as const).map((m) => (
                <button key={m} type="button" role="radio" aria-checked={form.greetingMode === m} disabled={readOnly} onClick={() => setForm({ ...form, greetingMode: m })}
                  style={{ minHeight: 40, padding: "0 20px", borderRadius: 999, border: "1.5px solid var(--purple)", fontSize: 15, fontWeight: 600, background: form.greetingMode === m ? "var(--purple)" : "#fff", color: form.greetingMode === m ? "#fff" : "var(--purple)" }}>
                  {m === "warn" ? "Warn" : "Block"}
                </button>
              ))}
            </div>
            <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>Warn lets the agent send anyway. Block refuses a reply that is only a greeting.</span>
          </fieldset>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: "12px 24px" }}>
            {FIELDS.map((f) => (
              <label key={f.key} style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <input type="number" aria-label={f.label} step={f.step} value={form.nums[f.key]} disabled={readOnly} readOnly={readOnly} onChange={(e) => setForm({ ...form, nums: { ...form.nums, [f.key]: e.target.value } })} style={input} />
                <span style={{ display: "flex", flexDirection: "column", flex: "1 1 0", minWidth: 0 }}>
                  <span style={{ fontWeight: 600, fontSize: 15 }}>{f.label}</span>
                  <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>{f.hint}</span>
                </span>
              </label>
            ))}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <strong>Exceptions</strong>
            <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>A reply that matches an exception is never merged. Put one pattern on each line.</span>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 12 }}>
              {form.exceptions.map((e, i) => (
                <div key={e.kind} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                  <Toggle label={e.label} checked={e.enabled} disabled={readOnly} onChange={(on) => setForm({ ...form, exceptions: form.exceptions.map((x, j) => (j === i ? { ...x, enabled: on } : x)) })} />
                  <textarea aria-label={`${e.label} Patterns`} rows={3} value={e.patterns} placeholder={e.kind === "topic_change" ? "No patterns: decided by the brief" : "One pattern on each line"} disabled={readOnly || e.kind === "topic_change"}
                    onChange={(ev) => setForm({ ...form, exceptions: form.exceptions.map((x, j) => (j === i ? { ...x, patterns: ev.target.value } : x)) })}
                    style={{ border: "1.5px solid var(--ink)", borderRadius: 9, padding: "6px 10px", fontFamily: "inherit", fontSize: 14, color: "var(--ink)", resize: "vertical" }} />
                </div>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <strong>Queues</strong>
            <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
              {form.queues.map((q, i) => <Toggle key={q.queue} label={q.queue} checked={q.enabled} disabled={readOnly} onChange={(on) => setForm({ ...form, queues: form.queues.map((x, j) => (j === i ? { ...x, enabled: on } : x)) })} />)}
            </div>
          </div>

          {error && <div role="alert" style={{ border: "1.5px solid #E0A526", background: "var(--status-watch-bg)", color: "var(--status-watch-ink)", borderRadius: 10, padding: "8px 12px", fontSize: 14, fontWeight: 600 }}>{error}</div>}
          {note && <div role="status" style={{ color: "var(--status-ok-ink)", fontSize: 14, fontWeight: 600 }}>{note}</div>}
          <div><Button type="submit" disabled={busy || readOnly} style={{ borderRadius: 999, padding: "0 22px" }}>Save Reply Consolidation</Button></div>
        </form>
      )}
    </Card>
  );
}
