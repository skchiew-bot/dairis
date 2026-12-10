import { useEffect, useRef, useState } from "react";
import { Toggle, useDisplaySettings } from "../ui";
import { Link } from "../router";
import { useSession } from "../api/session";
import { canManageSettings, SETTINGS_READ_ONLY } from "../api/permissions";

/**
 * Header Settings menu (gear button), on every screen. Blinking Alerts, Show API Activity and Animate Turn Arrows are administrator display settings:
 * only a person with settings.manage can change them (the API refuses anyone else), so for everyone else they show read only.
 */
export function SettingsMenu() {
  const [open, setOpen] = useState(false);
  const { blinkEnabled, setBlinkEnabled, apiActivityVisible, setApiActivityVisible, turnArrowsAnimated, setTurnArrowsAnimated } = useDisplaySettings();
  const box = useRef<HTMLDivElement>(null);
  const readOnly = !canManageSettings(useSession());
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div ref={box} style={{ position: "relative" }}>
      <button type="button" aria-haspopup="true" aria-expanded={open} aria-label="Settings" title="Settings" onClick={() => setOpen(!open)}
        style={{ width: 44, height: 44, display: "inline-flex", alignItems: "center", justifyContent: "center", border: "1px solid var(--chrome-line)", background: open ? "var(--chrome-3)" : "var(--chrome-2)", color: "#fff", borderRadius: "50%", padding: 0 }}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
      </button>
      {open && (
        <div role="menu" aria-label="Settings" style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 20, width: 320, background: "#fff", border: "1px solid var(--line)", borderRadius: 12, padding: 16, boxShadow: "0 12px 32px rgba(32,20,90,0.18)", display: "flex", flexDirection: "column", gap: 8 }}>
          {readOnly && <p role="note" style={{ margin: 0, fontSize: 13, lineHeight: "18px", color: "var(--ink)", fontWeight: 600 }}>{SETTINGS_READ_ONLY}</p>}
          <Toggle label="Blinking Alerts" checked={blinkEnabled} disabled={readOnly} onChange={setBlinkEnabled} />
          <p style={{ margin: 0, fontSize: 13, lineHeight: "18px", color: "var(--ink-muted)" }}>Only very critical or priority items blink · Administrator setting</p>
          <Toggle label="Show API Activity" checked={apiActivityVisible} disabled={readOnly} onChange={setApiActivityVisible} />
          <p style={{ margin: 0, fontSize: 13, lineHeight: "18px", color: "var(--ink-muted)" }}>Shows the raw Airis API bar on the Workbench · Administrator setting</p>
          <Toggle label="Animate Turn Arrows" checked={turnArrowsAnimated} disabled={readOnly} onChange={setTurnArrowsAnimated} />
          <p style={{ margin: 0, fontSize: 13, lineHeight: "18px", color: "var(--ink-muted)" }}>Arrows beside each chat move to show whose turn it is.</p>
          <Link to="/settings" role="menuitem" onClick={() => setOpen(false)} style={{ fontWeight: 700, fontSize: 15, color: "var(--status-info-ink)", minHeight: 40, display: "inline-flex", alignItems: "center" }}>Chat Timing Settings</Link>
        </div>
      )}
    </div>
  );
}
