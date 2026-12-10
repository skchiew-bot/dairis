import { useState } from "react";
import type { BurstSettlingError, PauseOverrideReason, SendPausedError } from "@dairis/contracts";
import { Button, StatusPill } from "../../ui";
import { clockLabel } from "./holdView";
import { Check, Sparkle, Warn } from "./icons";
import { ACTION_STYLE, secondsTo, type AdviceView, type FlagRow, type ValidationView } from "./sendFlow";

/**
 * The cards around the composer for docs/behavioral-intelligence.md 5.3 to 5.7. Each shows what the API returned and offers the
 * agent's choices as buttons; the parent sends. Pastel tones, the hard stop in the bold critical tone, never brand red.
 */

const pill = { borderRadius: 999, padding: "0 18px", minHeight: 38 } as const;

function ActionChip({ row }: { row: FlagRow }) {
  const st = ACTION_STYLE[row.action];
  return <span className="wb-chip" style={{ background: st.bg, color: st.ink, fontWeight: row.action === "block" ? 700 : 600 }}>{row.actionLabel}</span>;
}

function Rows({ rows }: { rows: FlagRow[] }) {
  return (
    <ul className="wb-guard-rows">
      {rows.map((r) => (
        <li key={r.criterion} data-criterion={r.criterion} data-action={r.action} className="wb-guard-row">
          <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}><ActionChip row={r} /><strong style={{ fontSize: 13.5 }}>{r.label}</strong></span>
          <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
            {r.reason && <span>{r.reason}</span>}
            <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{[r.evidence ? `Evidence: ${r.evidence}` : null, r.source].filter(Boolean).join(" · ")}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function NotAssessed({ items }: { items: ValidationView["notAssessed"] }) {
  if (!items.length) return null;
  return (
    <details data-not-assessed style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>{`Not Assessed (${items.length})`}</summary>
      <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{items.map((i) => <li key={i.label}>{i.label} · {i.note}</li>)}</ul>
    </details>
  );
}

/**
 * Response validation (5.6) for the draft in the box, or for the reply that just went out. Warning: Send Anyway resends with
 * acknowledgeWarnings. Hard stop: the rows, and the Use Rewrite strip unless the existing Message Blocked alert already shows it.
 */
export function ValidationPanel({ view, sent, busy, locked, blockShownAbove, onAcknowledge, onUseRewrite, onEdit, onDismiss }: {
  view: ValidationView; sent: boolean; busy: boolean; locked: boolean; blockShownAbove: boolean;
  onAcknowledge: () => void; onUseRewrite: (rewrite: string) => void; onEdit: () => void; onDismiss: () => void;
}) {
  if (view.flagged.length === 0) {
    return (
      <div role="status" data-validation="pass" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5, color: "var(--ink-muted)" }}>
        <span style={{ display: "inline-flex", gap: 6, alignItems: "center", color: "var(--status-ok-ink)", fontWeight: 600 }}><Check size={13} />{view.caption}</span>
        <NotAssessed items={view.notAssessed} />
      </div>
    );
  }
  const block = view.verdict === "block";
  // A reply that already went out (Send Anyway) asks for no decision: its warnings read as guidance, with no Send Anyway on an empty box.
  const warn = view.verdict === "warn" && !sent;
  const line = block ? "var(--status-critical-bg)" : warn ? "#E0A526" : "var(--purple-200)";
  const bg = block ? "#FEF1EF" : warn ? "#FFF8E6" : "var(--purple-100)";
  const title = block ? "Airis Stopped This Reply" : warn ? "Airis Warns Before Sending" : sent ? "Sent · Guidance from Airis" : "Guidance from Airis";
  const ownBlock = block && !blockShownAbove && !!view.rewrite;
  return (
    <section role={ownBlock ? "alert" : "group"} aria-label="Response Validation" data-validation={view.verdict} className="wb-guard" style={{ border: `1.5px solid ${line}`, background: bg }}>
      <span className="wb-guard-head">
        {ownBlock ? <StatusPill tone="critical" blink><Warn />Message Blocked</StatusPill> : <Sparkle size={14} />}
        <strong>{title}</strong>
        <span style={{ marginLeft: "auto", fontSize: 12.5, color: "var(--ink-muted)" }}>{view.caption}</span>
        {!block && !warn && <button type="button" aria-label="Dismiss Guidance" onClick={onDismiss} style={{ border: 0, background: "transparent", color: "var(--ink-muted)", fontSize: 18, lineHeight: 1, padding: "0 4px", minHeight: 28 }}>×</button>}
      </span>
      <Rows rows={view.flagged} />
      <NotAssessed items={view.notAssessed} />
      {ownBlock && (
        // The original is the draft in the reply box just below, so only the rewrite is shown here.
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "stretch" }}>
          <div style={{ flex: "1 1 260px", border: "1.5px solid var(--purple)", borderRadius: 10, padding: "6px 10px", background: "#fff" }}>
            <strong style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--status-info-ink)" }}><Sparkle size={12} /> Airis Rewrite · Needs Your Approval</strong>{view.rewrite}
          </div>
          <Button disabled={busy} onClick={() => onUseRewrite(view.rewrite!)} style={{ ...pill, alignSelf: "center" }}>Use Rewrite</Button>
        </div>
      )}
      {warn && (
        <span className="wb-guard-actions">
          <Button disabled={busy} onClick={onEdit} style={pill}>Edit Reply</Button>
          <Button variant="secondary" disabled={busy || locked} onClick={onAcknowledge} style={pill}>Send Anyway</Button>
          <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>Send Anyway is recorded as your decision.</span>
        </span>
      )}
    </section>
  );
}

/**
 * Optimization advice (5.7, recommend mode): nothing was held or sent. Keep Writing leaves the draft in the box; Send Recommended
 * sends Airis's one reply (the agent's approval when it adds words); Send as Written sends the draft.
 */
export function AdviceCard({ view, busy, locked, onKeepWriting, onSendRecommended, onSendAsWritten }: {
  view: AdviceView; busy: boolean; locked: boolean; onKeepWriting: () => void; onSendRecommended: (text: string) => void; onSendAsWritten: () => void;
}) {
  const box = { flex: "1 1 200px", minWidth: 0, borderRadius: 10, padding: "6px 10px", background: "#fff", fontSize: 13.5 } as const;
  return (
    <section role="group" aria-label={view.title} data-advice className="wb-guard" style={{ border: "1.5px solid var(--purple-200)", background: "var(--purple-100)" }}>
      <span className="wb-guard-head">
        <Sparkle size={14} /><strong>{view.title}</strong>
        {view.saving && <span className="wb-chip" style={{ marginLeft: "auto", background: "var(--status-ok-bg)", color: "var(--status-ok-ink)" }}>{view.saving}</span>}
      </span>
      <span>{view.text}</span>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "stretch" }}>
        <div style={{ ...box, border: "1px solid var(--line)" }}>
          <strong style={{ display: "block", fontSize: 12, color: "var(--muted-on-lavender)" }}>Your Draft</strong>{view.original}
        </div>
        {view.recommendation && (
          <div style={{ ...box, border: "1.5px solid var(--purple)" }}>
            <strong style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", fontSize: 12, color: "var(--status-info-ink)" }}>
              <Sparkle size={12} />{view.airisWording ? "Airis Wording · Needs Your Approval" : "Recommended"}
            </strong>
            {view.recommendation}
          </div>
        )}
      </div>
      {view.preserved.length > 0 && (
        <span data-preserved style={{ display: "flex", gap: "4px 12px", flexWrap: "wrap", alignItems: "center", fontSize: 12.5 }}>
          <span style={{ color: "var(--ink-muted)" }}>{view.recommendation ? "Kept from your draft:" : "In your draft:"}</span>
          {view.preserved.map((p) => (
            <span key={p.text} data-kept={p.kept} style={{ display: "inline-flex", gap: 4, alignItems: "center", fontWeight: 600, color: p.kept ? "var(--status-ok-ink)" : "var(--status-watch-ink)" }}>
              {p.kept ? <Check size={12} /> : <span aria-hidden="true">–</span>}{p.text}<span className="sr-only">{p.kept ? " kept" : " not kept"}</span>
            </span>
          ))}
        </span>
      )}
      <span className="wb-guard-actions">
        <Button disabled={busy} onClick={onKeepWriting} style={pill}>Keep Writing</Button>
        {view.recommendation && <Button variant="secondary" disabled={busy || locked} onClick={() => onSendRecommended(view.recommendation!)} style={pill}>Send Recommended</Button>}
        <Button variant="secondary" disabled={busy || locked} onClick={onSendAsWritten} style={pill}>Send as Written</Button>
      </span>
    </section>
  );
}

/**
 * The cooldown refused a send (5.3) and the agent may send now with a reason. The API's message first, then the reasons it
 * offers, an optional note and Send Now, which resends with pauseOverride. With overrides off this card never shows.
 */
export function CooldownOverride({ refusal, busy, locked, onSendNow }: {
  refusal: SendPausedError; busy: boolean; locked: boolean; onSendNow: (reason: PauseOverrideReason, label: string, note: string) => void;
}) {
  const [reason, setReason] = useState<PauseOverrideReason | null>(null);
  const [note, setNote] = useState("");
  const chosen = refusal.overrideReasons.find((r) => r.reason === reason) ?? null;
  return (
    <section role="group" aria-label="Send During the Cooldown" data-pause-override className="wb-guard" style={{ border: "1.5px solid #E0A526", background: "#FFF8E6" }}>
      <span style={{ fontWeight: 600, color: "var(--status-watch-ink)" }}>{refusal.message}</span>
      <span className="wb-guard-actions">
        <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>Send now only for:</span>
        <span role="radiogroup" aria-label="Reason to Send Now" style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
          {refusal.overrideReasons.map((r) => (
            <button key={r.reason} type="button" role="radio" aria-checked={reason === r.reason} className="wb-reason" onClick={() => setReason(r.reason)}>{r.label}</button>
          ))}
        </span>
      </span>
      <span className="wb-guard-actions">
        <input type="text" aria-label="Note for the Audit Trail" placeholder="Note (optional)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} style={{ flex: "1 1 200px" }} />
        <Button disabled={!chosen || busy || locked} onClick={() => chosen && onSendNow(chosen.reason, chosen.label, note)} style={pill}>Send Now</Button>
      </span>
    </section>
  );
}

/** The burst guard (5.5): the customer is still explaining. The countdown runs to settlesAt; then the note goes and Send works. */
export function BurstNote({ refusal, now, busy, locked, onSendAnyway }: { refusal: BurstSettlingError; now: number; busy: boolean; locked: boolean; onSendAnyway: () => void }) {
  const left = secondsTo(refusal.settlesAt, now);
  return (
    <div role="status" data-burst-guard className="wb-guard" style={{ border: "1.5px solid var(--purple-200)", background: "var(--purple-100)", flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
      <span style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 2, color: "var(--status-info-ink)" }}>
        <strong style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 14 }}><Sparkle size={14} />The customer is still explaining</strong>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{`${refusal.count} messages so far · Ready in ${clockLabel(left)}`}</span>
      </span>
      <Button variant="secondary" disabled={busy || locked} onClick={onSendAnyway} style={pill}>Send Anyway</Button>
    </div>
  );
}

/** A short line after a send, such as "Essential message · Sent during the cooldown". */
export function GuardCaption({ text }: { text: string }) {
  return (
    <div role="status" data-guard-caption style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, color: "var(--status-ok-ink)", fontWeight: 600 }}>
      <Check size={13} />{text}
    </div>
  );
}
