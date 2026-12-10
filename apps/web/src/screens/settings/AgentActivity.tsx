import { useEffect, useState } from "react";
import type { ActivitySettings } from "@dairis/contracts";
import { putActivitySettings } from "../../api/client";
import { refreshActivitySettings, setActivitySettingsSnapshot, useActivitySettings } from "../../activity/activitySettings";
import { Card, Toggle } from "../../ui";

const TOGGLES: { key: keyof ActivitySettings; label: string; caption: string }[] = [
  {
    key: "trackingEnabled",
    label: "Track Agent Focus",
    caption: "Records which chat is on screen, whether the Workbench is visible and focused, and that typing or clicking happened. No typed text is ever recorded. Off: the Workbench sends nothing.",
  },
  {
    key: "agentNudges",
    label: "Airis Help Nudges for Agents",
    caption: "Shows the agent a supportive Airis Can Help card when two or more struggle signals agree. No typed text is ever recorded.",
  },
];

/** Agent Activity card: GET and PUT /v1/settings/activity. Each switch saves at once; the API audits the change. readOnly: the values show, nothing can be changed. */
export function AgentActivity({ readOnly = false }: { readOnly?: boolean }) {
  const s = useActivitySettings();
  const [busy, setBusy] = useState<keyof ActivitySettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { void refreshActivitySettings(); }, []);

  const change = async (key: keyof ActivitySettings, on: boolean) => {
    setBusy(key); setError(null); setNote(null);
    const r = await putActivitySettings({ [key]: on });
    setBusy(null);
    if (r.ok) { setActivitySettingsSnapshot(r.data); setNote("Saved. Open Workbenches follow the new setting straight away."); }
    else setError(r.unavailable ? "The Agent Activity settings are not available yet." : r.error);
  };

  return (
    <Card title="Agent Activity">
      {(s.state === "idle" || s.state === "loading") && <p style={{ margin: 0 }}>Loading the Agent Activity settings.</p>}
      {s.state === "unavailable" && <p style={{ margin: 0 }}>The Agent Activity settings are not available yet.</p>}
      {s.state === "error" && !s.data && <p role="alert" style={{ margin: 0 }}>{s.error ?? "The Agent Activity settings could not be loaded."}</p>}
      {s.data && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 14 }}>Focus is what was on screen; active handling is what was done. Neither is a performance score · Administrator setting</p>
          {TOGGLES.map((t) => (
            <div key={t.key} data-setting={t.key} style={{ display: "flex", flexDirection: "column", gap: 4, opacity: busy === t.key ? 0.6 : 1 }}>
              <Toggle label={t.label} checked={s.data![t.key]} disabled={readOnly} onChange={(on) => { if (!busy && !readOnly) void change(t.key, on); }} />
              <span style={{ fontSize: 13, color: "var(--ink-muted)", paddingLeft: 54 }}>{t.caption}</span>
            </div>
          ))}
          {error && <div role="alert" style={{ border: "1.5px solid #E0A526", background: "var(--status-watch-bg)", color: "var(--status-watch-ink)", borderRadius: 10, padding: "8px 12px", fontSize: 14, fontWeight: 600 }}>{error}</div>}
          {note && <div role="status" style={{ color: "var(--status-ok-ink)", fontSize: 14, fontWeight: 600 }}>{note}</div>}
        </div>
      )}
    </Card>
  );
}
