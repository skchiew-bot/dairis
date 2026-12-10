import { useEffect, useState, type CSSProperties } from "react";
import type { ChatTimingSettings } from "@dairis/contracts";
import { getChatTiming, putChatTiming } from "../../api/client";
import { useSession } from "../../api/session";
import { canManageSettings, SETTINGS_READ_ONLY } from "../../api/permissions";
import { navigate } from "../../router";
import { ScreenHeader } from "../../shell/ScreenHeader";
import { Button, Card, Toggle } from "../../ui";
import { ReplyConsolidation } from "./ReplyConsolidation";
import { AgentActivity } from "./AgentActivity";
import { IntelligenceSettings } from "./IntelligenceSettings";
import { SettingsHistoryCard } from "./SettingsHistory";

type NumberKey = "firstReminderAfterMin" | "reminderCount" | "betweenRemindersMin" | "closeAfterFinalMin" | "agentWaitAlertMin" | "sendPauseSec";
const FIELDS: { key: NumberKey; label: string; hint: string; step: number; min: number; max: number }[] = [
  { key: "firstReminderAfterMin", label: "First Reminder After (Min)", hint: "Customer silence before Airis sends the first reminder.", step: 0.5, min: 0.5, max: 60 },
  { key: "reminderCount", label: "Number of Reminders", hint: "From 0 to 3. The last one warns that the chat will close.", step: 1, min: 0, max: 3 },
  { key: "betweenRemindersMin", label: "Time Between Reminders (Min)", hint: "Gap between one reminder and the next.", step: 0.5, min: 0.5, max: 60 },
  { key: "closeAfterFinalMin", label: "Close After Final Reminder (Min)", hint: "Airis closes the chat as No Response after this wait.", step: 0.5, min: 0.5, max: 60 },
  { key: "agentWaitAlertMin", label: "Agent Wait Alert (Min)", hint: "A chat waiting on the agent turns amber at this time, and bold amber at twice that.", step: 0.5, min: 0.5, max: 60 },
  { key: "sendPauseSec", label: "Pause Send After a Reply (Sec)", hint: "Send switches off for this long after a reply goes out, or until the customer replies. 0 turns it off.", step: 1, min: 0, max: 120 },
];

const input: CSSProperties = { width: 110, minHeight: 40, boxSizing: "border-box", border: "1.5px solid var(--ink)", borderRadius: 9, padding: "0 10px", fontSize: 15, fontFamily: "inherit", color: "var(--ink)", background: "#fff" };

/** Chat Timing card: GET and PUT /v1/settings/chat-timing. The API validates; its 400 message is shown as it is. readOnly: the values show, nothing can be changed. */
function ChatTiming({ readOnly }: { readOnly: boolean }) {
  const [saved, setSaved] = useState<ChatTimingSettings | null>(null);
  const [flags, setFlags] = useState({ remindersEnabled: true, demoSpeed: true });
  const [nums, setNums] = useState<Record<NumberKey, string>>({ firstReminderAfterMin: "", reminderCount: "", betweenRemindersMin: "", closeAfterFinalMin: "", agentWaitAlertMin: "", sendPauseSec: "" });
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const show = (s: ChatTimingSettings) => {
    setSaved(s);
    setFlags({ remindersEnabled: s.remindersEnabled, demoSpeed: s.demoSpeed });
    setNums({ firstReminderAfterMin: String(s.firstReminderAfterMin), reminderCount: String(s.reminderCount), betweenRemindersMin: String(s.betweenRemindersMin), closeAfterFinalMin: String(s.closeAfterFinalMin), agentWaitAlertMin: String(s.agentWaitAlertMin), sendPauseSec: String(s.sendPauseSec) });
  };
  useEffect(() => {
    let live = true;
    void getChatTiming().then((r) => { if (!live) return; if (r.ok) { show(r.data); setState("ready"); } else setState("unavailable"); });
    return () => { live = false; };
  }, []);

  const save = async () => {
    if (readOnly) return;
    setBusy(true); setError(null); setNote(null);
    const body: Record<string, unknown> = { ...flags };
    for (const f of FIELDS) body[f.key] = nums[f.key].trim() === "" ? Number.NaN : Number(nums[f.key]);
    const r = await putChatTiming(body as Partial<ChatTimingSettings>);
    setBusy(false);
    if (r.ok) { show(r.data); setNote("Saved. New timings apply from the next check."); }
    else setError(r.error);
  };

  return (
    <Card title="Chat Timing">
      {state === "loading" && <p style={{ margin: 0 }}>Loading the timing settings.</p>}
      {state === "unavailable" && <p style={{ margin: 0 }}>The timing settings are not available yet.</p>}
      {state === "ready" && (
        <form noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 14 }}>Controls the reminders Airis sends when a customer goes quiet, and when a waiting chat turns amber · Administrator setting</p>
          <Toggle label="Reminders" checked={flags.remindersEnabled} disabled={readOnly} onChange={(on) => setFlags({ ...flags, remindersEnabled: on })} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "12px 24px" }}>
          {FIELDS.map((f) => (
            <label key={f.key} style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <input type="number" aria-label={f.label} step={f.step} min={f.min} max={f.max} value={nums[f.key]} disabled={readOnly} readOnly={readOnly} onChange={(e) => setNums({ ...nums, [f.key]: e.target.value })} style={input} />
              <span style={{ display: "flex", flexDirection: "column", flex: "1 1 0", minWidth: 0 }}>
                <span style={{ fontWeight: 600, fontSize: 15 }}>{f.label}</span>
                <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>{f.hint}</span>
              </span>
            </label>
          ))}
          </div>
          <Toggle label="Demo Speed" checked={flags.demoSpeed} disabled={readOnly} onChange={(on) => setFlags({ ...flags, demoSpeed: on })} />
          <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 13 }}>With demo speed on, one setting minute passes in 10 seconds for chats where the customer goes quiet.</p>
          {error && <div role="alert" style={{ border: "1.5px solid #E0A526", background: "var(--status-watch-bg)", color: "var(--status-watch-ink)", borderRadius: 10, padding: "8px 12px", fontSize: 14, fontWeight: 600 }}>{error}</div>}
          {note && <div role="status" style={{ color: "var(--status-ok-ink)", fontSize: 14, fontWeight: 600 }}>{note}</div>}
          <div><Button type="submit" disabled={busy || !saved || readOnly} style={{ borderRadius: 999, padding: "0 22px" }}>Save Chat Timing</Button></div>
        </form>
      )}
    </Card>
  );
}

export function Settings() {
  const session = useSession();
  useEffect(() => { if (!session) navigate("/"); }, [session]);
  if (!session) return null;
  // Only a person with settings.manage (the Team Lead) can change settings; everyone else sees the values read only.
  const readOnly = !canManageSettings(session);
  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", background: "var(--grey-100)" }}>
      <ScreenHeader />
      <main style={{ flex: 1, padding: "16px 24px", display: "flex", justifyContent: "center" }}>
        <div style={{ width: "min(900px, 100%)", display: "flex", flexDirection: "column", gap: 16 }}>
          <h1 style={{ margin: 0 }}>Settings</h1>
          {readOnly && <p role="note" style={{ margin: 0, color: "var(--ink-muted)", fontSize: 14 }}>{SETTINGS_READ_ONLY}</p>}
          <ChatTiming readOnly={readOnly} />
          <AgentActivity readOnly={readOnly} />
          <ReplyConsolidation readOnly={readOnly} />
          <IntelligenceSettings readOnly={readOnly} />
          <SettingsHistoryCard />
        </div>
      </main>
    </div>
  );
}
