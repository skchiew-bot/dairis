import { useEffect, useRef, useState } from "react";
import type { DemoUser } from "@dairis/contracts";
import { getDemoUsers, signInDemo } from "../api/client";
import { setSession, useSession } from "../api/session";
import { signOut } from "../api/signOut";

const signOutChip = { fontSize: 14, fontWeight: 600, color: "var(--on-chrome)", background: "transparent", border: "1px solid var(--chrome-line)", borderRadius: 999, padding: "0 14px", minHeight: 44, whiteSpace: "nowrap" as const, cursor: "pointer" };

const initialsOf = (name: string) => { const p = name.split(/\s+/).filter(Boolean); return (p.length > 1 ? p[0][0] + p[p.length - 1][0] : (p[0] ?? "AG").slice(0, 2)).toUpperCase(); };

/** Header person chip: name and role, with a Switch Demo User menu (Simulator) and Sign Out. Signing in again replaces the stored session; the screen reloads its data. */
export function PersonMenu() {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<DemoUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  useEffect(() => {
    if (!open || users) return;
    let live = true;
    void getDemoUsers().then((r) => { if (!live) return; if (r.ok) setUsers(r.data.users); else setError(r.unavailable ? "Not available yet" : r.error); });
    return () => { live = false; };
  }, [open, users]);

  if (!session) return null;
  const role = session.role ?? "Agent";
  // Live: one signed-in person, no Switch Demo User (that would sign in to the Simulator).
  if (session.world === "ewallet") {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <span aria-label={`Signed in as ${session.agentName}, ${role}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600, color: "var(--on-chrome)", background: "var(--chrome-2)", border: "1px solid var(--chrome-line)", borderRadius: 999, padding: "3px 12px 3px 4px", whiteSpace: "nowrap", minHeight: 44, boxSizing: "border-box" }}>
        <span aria-hidden="true" style={{ width: 30, height: 30, borderRadius: "50%", background: "var(--purple)", color: "#fff", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 12 }}>{initialsOf(session.agentName)}</span>
        <span data-testid="person-chip">{session.agentName} · {session.team ?? role}</span>
      </span>
      <button type="button" onClick={() => void signOut()} style={signOutChip}>Sign Out</button>
      </span>
    );
  }
  const switchTo = async (u: DemoUser) => {
    if (u.id === session.agentId) { setOpen(false); return; }
    setBusy(u.id); setError(null);
    const r = await signInDemo({ mode: "simulator", agentId: u.id });
    setBusy(null);
    if (r.ok) { setSession(r.data); setOpen(false); } else setError(r.error);
  };

  return (
    <div ref={box} style={{ position: "relative" }}>
      <button type="button" aria-haspopup="true" aria-expanded={open} aria-label={`Signed in as ${session.agentName}, ${role}. Switch Demo User`} onClick={() => setOpen(!open)}
        style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600, color: "var(--on-chrome)", background: open ? "var(--chrome-3)" : "var(--chrome-2)", border: "1px solid var(--chrome-line)", borderRadius: 999, padding: "3px 12px 3px 4px", whiteSpace: "nowrap", minHeight: 44 }}>
        <span aria-hidden="true" style={{ width: 30, height: 30, borderRadius: "50%", background: "var(--purple)", color: "#fff", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 12 }}>{initialsOf(session.agentName)}</span>
        <span data-testid="person-chip">{session.agentName}<span className="person-team"> · {session.team ?? role}</span></span>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div role="menu" aria-label="Switch Demo User" style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 30, width: 300, background: "#fff", border: "1px solid var(--line)", borderRadius: 12, padding: 12, boxShadow: "0 12px 32px rgba(32,20,90,0.18)", display: "flex", flexDirection: "column", gap: 4, color: "var(--ink)" }}>
          <strong style={{ fontSize: 15, padding: "2px 6px" }}>Switch Demo User</strong>
          <span style={{ fontSize: 13, padding: "0 6px" }}>Signed in as {session.agentName} · {role}{session.team ? ` · ${session.team}` : ""}</span>
          <span style={{ fontSize: 13, color: "var(--ink-muted)", padding: "0 6px 6px" }}>Sign in again as another fictional person</span>
          {!users && !error && <span role="status" style={{ padding: 6, fontSize: 14 }}>Loading people…</span>}
          {users?.map((u) => {
            const on = u.id === session.agentId;
            return (
              <button key={u.id} type="button" role="menuitemradio" aria-checked={on} disabled={busy !== null} onClick={() => void switchTo(u)}
                style={{ textAlign: "left", minHeight: 48, border: 0, borderRadius: 8, background: on ? "var(--purple-100)" : "transparent", color: "var(--ink)", padding: "4px 10px", display: "flex", flexDirection: "column", gap: 0 }}>
                <span style={{ fontWeight: 700, fontSize: 15 }}>{u.name}{on ? " · Signed In" : ""}</span>
                <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>{u.role} · {u.team}</span>
              </button>
            );
          })}
          <button type="button" role="menuitem" onClick={() => void signOut()}
            style={{ textAlign: "left", minHeight: 44, border: 0, borderTop: "1px solid var(--line)", borderRadius: 0, background: "transparent", color: "var(--purple)", fontWeight: 700, fontSize: 15, padding: "8px 10px 4px", marginTop: 4 }}>
            Sign Out
          </button>
          {error && <span role="alert" style={{ color: "var(--status-alert-ink)", fontSize: 13.5, fontWeight: 600, padding: "4px 6px" }}>{error}</span>}
        </div>
      )}
    </div>
  );
}
