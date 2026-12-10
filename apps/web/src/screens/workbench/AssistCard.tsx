import { useEffect, useState } from "react";
import type { AssistOffer } from "@dairis/contracts";
import { Button, StatusPill } from "../../ui";
import { assistView, stepsDone, type AssistAction } from "./assistView";
import { Sparkle } from "./icons";
import { TONE_STYLE } from "./tone";

const small = { minHeight: 34, borderRadius: 999, padding: "0 14px", fontSize: 14 } as const;

/**
 * Airis Can Help with an offer (docs/behavioral-intelligence.md 5.8): when the struggle level rises, Airis offers the most relevant
 * current Gold Case (with its relevance score, reasons and version), the approved playbook's steps as a checklist and the article,
 * and says why now. Opening any of them is "opened", ticking a step or I Used This is "used", Dismiss is "dismissed".
 * Pastel purple, never red: it offers help, it does not flag a fault.
 */
export function AssistCard({ offer, nudge, onOpenGold, onOpenPlaybook, onOpenArticle, onFeedback }: {
  offer: AssistOffer; nudge: string | null;
  onOpenGold: (id: string) => void; onOpenPlaybook: (id: string) => void; onOpenArticle: (id: string) => void;
  onFeedback: (action: AssistAction) => void;
}) {
  const v = assistView(offer);
  const [ticked, setTicked] = useState<number[]>([]);
  useEffect(() => { setTicked([]); }, [offer.offerId]);
  const t = TONE_STYLE.info;
  const tick = (i: number) => {
    setTicked((list) => (list.includes(i) ? list.filter((x) => x !== i) : [...list, i]));
    if (!ticked.includes(i)) onFeedback("used");
  };
  const box = { background: "#fff", border: "1px solid var(--purple-200)", borderRadius: 10, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 4 } as const;
  return (
    <section aria-label="Airis Can Help" data-airis-help data-assist-offer={v.offerId} style={{ margin: "0 14px", background: t.bg, border: `1.5px solid ${t.line}`, borderRadius: 14, padding: "10px 14px", fontSize: 14.5, color: "var(--ink)", display: "flex", flexDirection: "column", gap: 8 }}>
      <h2 style={{ margin: 0, fontSize: 16, lineHeight: "24px", fontWeight: 700, color: "var(--status-info-ink)", display: "flex", alignItems: "center", gap: 6 }}><Sparkle size={15} />Airis Can Help</h2>
      {nudge && <span>{nudge}</span>}
      {v.goldCase && (
        <div style={box} data-assist-gold={v.goldCase.id}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--status-info-ink)" }}>Gold Case</span>
          <strong style={{ fontSize: 14.5 }}>{v.goldCase.title}</strong>
          <span style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <StatusPill tone={v.goldCase.relevance.tone}>{v.goldCase.relevance.score}</StatusPill>
            <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{v.goldCase.relevance.version}</span>
            {v.goldCase.relevance.reviewDue && <StatusPill tone="watch">Review Due</StatusPill>}
          </span>
          {v.goldCase.relevance.reasons.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--ink-muted)" }}>{v.goldCase.relevance.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          )}
          <span><Button variant="secondary" onClick={() => { onFeedback("opened"); onOpenGold(v.goldCase!.id); }} style={small}>Open Gold Case</Button></span>
        </div>
      )}
      {v.steps.length > 0 && (
        <div style={box} data-assist-steps>
          <span style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 12.5 }}>
            <strong style={{ color: "var(--status-info-ink)" }}>Steps</strong>
            <span style={{ color: "var(--ink-muted)" }}>{[v.stepsFrom, stepsDone(ticked.length, v.steps.length)].filter(Boolean).join(" · ")}</span>
          </span>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
            {v.steps.map((s, i) => {
              const on = ticked.includes(i);
              return (
                <li key={i}>
                  <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer", fontSize: 14 }}>
                    <input type="checkbox" checked={on} onChange={() => tick(i)} style={{ flex: "none", width: 18, height: 18, margin: "2px 0 0", accentColor: "var(--status-ok-strong)" }} />
                    <span style={{ textDecoration: on ? "line-through" : "none", color: on ? "var(--ink-muted)" : "var(--ink)" }}>{s}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {v.playbook && (
            <span style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", fontSize: 13 }}>
              <span style={{ color: "var(--ink-muted)" }}>{v.playbook.title} · {v.playbook.version}</span>
              <Button variant="secondary" onClick={() => { onFeedback("opened"); onOpenPlaybook(v.playbook!.id); }} style={small}>Open Playbook</Button>
            </span>
          )}
        </div>
      )}
      {!v.steps.length && v.playbook && (
        <span style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <span>{v.playbook.title}</span>
          <Button variant="secondary" onClick={() => { onFeedback("opened"); onOpenPlaybook(v.playbook!.id); }} style={small}>Open Playbook</Button>
        </span>
      )}
      {v.article && (
        <span style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <span style={{ minWidth: 0 }}><span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--status-info-ink)" }}>Article · </span>{v.article.title}</span>
          <Button variant="secondary" onClick={() => { onFeedback("opened"); onOpenArticle(v.article!.id); }} style={small}>Open Article</Button>
        </span>
      )}
      <span style={{ fontSize: 13, color: "var(--muted-on-lavender)" }}>{`Why now · ${v.why}`}</span>
      <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button onClick={() => onFeedback("used")} style={small}>I Used This</Button>
        <Button variant="ghost" onClick={() => onFeedback("dismissed")} style={small}>Dismiss</Button>
      </span>
    </section>
  );
}
