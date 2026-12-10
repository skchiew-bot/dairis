import { useState } from "react";
import { ApiBar, AppHeader, Avatar, Banner, Button, Card, FieldValue, StatusPill, Tabs, Toggle, useDisplaySettings, type Tone } from "./index";
import { useSession } from "../api/session";
import { canManageSettings } from "../api/permissions";

const tones: { tone: Tone; label: string }[] = [
  { tone: "ok", label: "On Track" }, { tone: "watch", label: "Watch" }, { tone: "alert", label: "Alert" },
  { tone: "critical", label: "Critical" }, { tone: "info", label: "Info" }, { tone: "neutral", label: "Neutral" },
];

export function UiKit() {
  const [tab, setTab] = useState("one");
  const { blinkEnabled, setBlinkEnabled } = useDisplaySettings();
  // Blinking is an administrator display setting: only settings.manage may change it (the API refuses anyone else).
  const readOnly = !canManageSettings(useSession());
  return (
    <div style={{ background: "var(--grey-100)", minHeight: "100vh" }}>
      <AppHeader><Avatar initials="CH" /></AppHeader>
      <main style={{ maxWidth: 1100, margin: "0 auto", padding: 24, display: "grid", gap: 16, gridTemplateColumns: "1fr 1fr" }}>
        <div style={{ gridColumn: "1 / -1" }}>
          <h1 style={{ margin: 0 }}>UI Kit</h1>
          <p style={{ margin: 0 }}>Brand primitives for every screen · Simulated data only</p>
        </div>
        <Card title="Buttons">
          <div style={{ display: "flex", gap: 8 }}><Button>Enter the Simulator</Button><Button variant="secondary">View Details</Button><Button variant="ghost">Cancel</Button><Button disabled>Disabled</Button></div>
        </Card>
        <Card title="Status Tones">
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {tones.map((t) => <StatusPill key={t.tone} tone={t.tone}>{t.label}</StatusPill>)}
            <StatusPill tone="critical" blink>Priority Chat</StatusPill>
          </div>
        </Card>
        <Card title="Tabs">
          <Tabs tabs={[{ id: "one", label: "WhatsApp" }, { id: "two", label: "Email" }, { id: "three", label: "Live Chat" }]} value={tab} onChange={setTab} />
          <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 13 }}>Selected tab · {tab.charAt(0).toUpperCase() + tab.slice(1)}</p>
        </Card>
        <Card title="Display Settings">
          <Toggle label="Blinking Alerts" checked={blinkEnabled} disabled={readOnly} onChange={setBlinkEnabled} />
          <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: 13 }}>Only very critical or priority items blink · Administrator setting</p>
        </Card>
        <Card title="Masked Fields">
          <FieldValue label="Name" value="•••• ••••••" masked />
          <FieldValue label="Phone" value="+60 00•-••• ••••" masked />
          <FieldValue label="Channel" value="WhatsApp" />
        </Card>
        <Card title="Banner and Avatar">
          <Banner />
          <div style={{ display: "flex", gap: 8 }}><Avatar initials="CH" /><Avatar initials="AZ" size={48} /></div>
        </Card>
        <div style={{ gridColumn: "1 / -1", border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden" }}>
          <ApiBar last={{ method: "GET", path: "/v1/meta", status: 200, body: '{"version":"0.1.0","dataMode":"simulated"}' }} />
        </div>
      </main>
    </div>
  );
}
