import { useEffect, useRef, useState } from "react";
import type { ChatDetailT } from "../../api/types";
import { TurnArrow } from "./TurnArrow";
import { NOTE_MAX, PARTIES, PARTY_HINT, PARTY_LABEL, PARTY_STYLE, QUICK_SWITCH, pendingCaption, takesNote, type Party } from "./pendingView";

/**
 * Pending party (docs/behavioral-intelligence.md 5.4, docs/waiting-switch.md): one control left of Send. Its face shows the API's
 * `waitingOn` with the turn arrow; a click on the face swaps agent and customer (a dependency goes back to the agent), as before.
 * The chevron opens a menu of all four parties, with an optional short note for an internal team or an external party.
 * Nothing here works out whose turn it is: every choice goes to POST /v1/chats/{id}/waiting and the chat is fetched again.
 */
export function WaitingToggle({ waitingOn, busy, onSet }: { waitingOn: ChatDetailT["waitingOn"]; busy: boolean; onSet: (on: Party, note?: string) => void }) {
  const [open, setOpen] = useState(false);
  const [noteFor, setNoteFor] = useState<Party | null>(null);
  const [note, setNote] = useState("");
  const box = useRef<HTMLSpanElement>(null);
  const noteInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  useEffect(() => { if (!open) { setNoteFor(null); setNote(""); } }, [open]);
  useEffect(() => { if (noteFor) noteInput.current?.focus(); }, [noteFor]);
  if (!waitingOn) return null;
  const st = PARTY_STYLE[waitingOn];
  const next = QUICK_SWITCH[waitingOn];
  const pick = (p: Party) => {
    if (takesNote(p)) { setNoteFor(p); setNote(""); return; }
    setOpen(false);
    if (p !== waitingOn) onSet(p);
  };
  const confirm = () => { if (!noteFor) return; setOpen(false); onSet(noteFor, note); };
  const face = { minHeight: 44, boxSizing: "border-box" as const, fontFamily: "inherit", fontSize: 15, fontWeight: 600, whiteSpace: "nowrap" as const, cursor: busy ? "default" : "pointer", opacity: busy ? 0.7 : 1, border: `1.5px solid ${st.line}`, background: st.bg, color: st.ink };
  return (
    <span ref={box} data-pending-party={waitingOn} style={{ position: "relative", flex: "none", display: "inline-flex" }}>
      <button type="button" data-waiting-toggle={waitingOn} aria-label={PARTY_LABEL[waitingOn]} title={`Switch to ${PARTY_LABEL[next]}`} aria-busy={busy || undefined} aria-disabled={busy}
        onClick={() => { if (!busy) onSet(next); }}
        style={{ ...face, display: "inline-flex", alignItems: "center", gap: 8, borderRadius: "999px 0 0 999px", borderRight: 0, padding: "0 14px 0 12px" }}>
        <TurnArrow waitingOn={waitingOn} size={18} decorative />
        {PARTY_LABEL[waitingOn]}
      </button>
      <button type="button" aria-label="Choose Who the Chat Waits For" aria-haspopup="menu" aria-expanded={open} aria-disabled={busy} title="Choose who the chat waits for"
        onClick={() => { if (!busy) setOpen((v) => !v); }}
        style={{ ...face, width: 38, padding: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: "0 999px 999px 0", borderLeft: `1px solid ${waitingOn === "agent" ? "rgba(255,255,255,0.45)" : st.line}` }}>
        <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d={open ? "M6 9l6 6 6-6" : "M6 15l6-6 6 6"} /></svg>
      </button>
      {open && (
        <div role="menu" aria-label="Who the Chat Waits For" className="wb-party-menu">
          {PARTIES.map((p) => (
            <div key={p} style={{ display: "flex", flexDirection: "column" }}>
              <button type="button" role="menuitemradio" aria-checked={p === waitingOn} className="wb-party-item" onClick={() => pick(p)}>
                <TurnArrow waitingOn={p} size={18} decorative />
                <span>{PARTY_LABEL[p]}</span>
                <small>{PARTY_HINT[p]}</small>
              </button>
              {noteFor === p && (
                <form onSubmit={(e) => { e.preventDefault(); confirm(); }} style={{ display: "flex", gap: 6, alignItems: "center", padding: "4px 10px 8px 38px" }}>
                  <input ref={noteInput} type="text" aria-label="Who Are You Waiting For" placeholder={p === "internal" ? "For example, Billing team" : "For example, Courier"} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)}
                    style={{ flex: "1 1 0", minWidth: 0, minHeight: 36, boxSizing: "border-box", border: "1.5px solid var(--ink)", borderRadius: 8, padding: "0 10px", font: "inherit", fontSize: 14, color: "var(--ink)" }} />
                  <button type="submit" style={{ minHeight: 36, border: "1px solid var(--purple)", borderRadius: 999, background: "var(--purple)", color: "#fff", fontWeight: 600, fontSize: 14, padding: "0 14px" }}>Set</button>
                </form>
              )}
            </div>
          ))}
          <span style={{ fontSize: 12.5, color: "var(--ink-muted)", padding: "4px 10px 2px" }}>The note is optional. It lasts until the next message.</span>
        </div>
      )}
    </span>
  );
}

/** The caption (who set it, and until when) and the API's refusal, shown beside the composer buttons. */
export function WaitingCaption({ setAt, note, party = null, source = null, partyNote = null }: {
  setAt: string | null; note: string | null; party?: ChatDetailT["waitingOn"]; source?: ChatDetailT["waitingSource"]; partyNote?: string | null;
}) {
  // Older callers pass only setAt: that is the agent's own setting.
  const caption = party || source ? pendingCaption({ waitingOn: party ?? "agent", waitingSource: source, waitingSetAt: setAt, waitingNote: partyNote }) : setAt ? pendingCaption({ waitingOn: "agent", waitingSource: "agent", waitingSetAt: setAt, waitingNote: null }) : null;
  if (!caption && !note) return null;
  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {caption && <span data-waiting-caption data-source={source ?? "agent"} style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{caption}</span>}
      {note && <span role="alert" style={{ fontSize: 12.5, color: "var(--status-watch-ink)" }}>{note}</span>}
    </span>
  );
}
