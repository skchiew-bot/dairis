import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { GovernanceAction, OptimizationMode, PacingSettings, ValidationGovernance, WhatsAppRateSettings } from "@dairis/contracts";
import { getPacingSettings, getReplyConsolidation, getValidationSettings, getWhatsAppRates, putPacingSettings, putReplyConsolidation, putValidationSettings, putWhatsAppRates, type ApiResult } from "../../api/client";
import { Button, Card, Toggle } from "../../ui";
import { ACTION_OPTIONS, CRITERIA, MODE_OPTIONS, OPTIMIZATION_CAPTION, changedCriteria, pacingBody, pacingForm, ratesBody, ratesForm, settingsError, type PacingForm, type RatesForm } from "./intelligenceView";

/*
 * Wave 2 Settings cards (docs/behavioral-intelligence.md 5.3 to 5.7): Conversation Pacing, Response Validation, Message Optimization
 * and WhatsApp Rates. Each loads its own route and saves with PUT; the API validates and audits. readOnly shows the values without
 * a way to change them, for people without settings.manage.
 */

const input: CSSProperties = { width: 110, minHeight: 40, boxSizing: "border-box", border: "1.5px solid var(--ink)", borderRadius: 9, padding: "0 10px", fontSize: 15, fontFamily: "inherit", color: "var(--ink)", background: "#fff" };
const caption: CSSProperties = { margin: 0, color: "var(--ink-muted)", fontSize: 14 };
const hint: CSSProperties = { margin: 0, fontSize: 13, color: "var(--ink-muted)" };
const fieldset: CSSProperties = { border: 0, margin: 0, padding: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: 14 };

type Load<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "failed"; text: string };

/** Loads one settings route once. 404, 501 and 503 read as not available yet. */
function useSettings<T>(get: () => Promise<ApiResult<T>>, what: string): [Load<T>, (d: T) => void] {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    void get().then((r) => { if (live) setLoad(r.ok ? { state: "ready", data: r.data } : { state: "failed", text: settingsError(r, what) }); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return [load, (data: T) => setLoad({ state: "ready", data })];
}

/** The shared frame: loading, failed, then the form with its error, note and Save button (hidden when read-only). */
function SettingsCard<T>({ title, what, load, readOnly, busy, error, note, save, saveLabel, children }: {
  title: string; what: string; load: Load<T>; readOnly?: boolean; busy: boolean; error: string | null; note: string | null; save: () => void; saveLabel: string; children: ReactNode;
}) {
  return (
    <Card title={title}>
      {load.state === "loading" && <p style={{ margin: 0 }}>Loading the {what}.</p>}
      {load.state === "failed" && <p style={{ margin: 0 }}>{load.text}</p>}
      {load.state === "ready" && (
        <form noValidate data-settings-card={title} onSubmit={(e) => { e.preventDefault(); if (!readOnly) save(); }} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <fieldset disabled={readOnly} style={fieldset}>{children}</fieldset>
          {error && <div role="alert" style={{ border: "1.5px solid #E0A526", background: "var(--status-watch-bg)", color: "var(--status-watch-ink)", borderRadius: 10, padding: "8px 12px", fontSize: 14, fontWeight: 600 }}>{error}</div>}
          {note && <div role="status" style={{ color: "var(--status-ok-ink)", fontSize: 14, fontWeight: 600 }}>{note}</div>}
          {readOnly
            ? <p style={hint}>Read only · Changing these settings needs the Manage Settings permission</p>
            : <div><Button type="submit" disabled={busy} style={{ borderRadius: 999, padding: "0 22px" }}>{saveLabel}</Button></div>}
        </form>
      )}
    </Card>
  );
}

function NumberField({ label, help, value, onChange, step = 1, min, max, disabled }: { label: string; help: string; value: string; onChange: (v: string) => void; step?: number; min: number; max: number; disabled?: boolean }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 14, opacity: disabled ? 0.6 : 1 }}>
      <input type="number" aria-label={label} step={step} min={min} max={max} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} style={input} />
      <span style={{ display: "flex", flexDirection: "column", flex: "1 1 0", minWidth: 0 }}>
        <span style={{ fontWeight: 600, fontSize: 15 }}>{label}</span>
        <span style={hint}>{help}</span>
      </span>
    </label>
  );
}

function Switch({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <Toggle label={label} checked={checked} onChange={onChange} />
      <span style={{ ...hint, paddingLeft: 54 }}>{help}</span>
    </div>
  );
}

/** Pill radios, as on the Reply Consolidation card. */
function Choice<V extends string>({ label, value, options, onChange, compact }: { label: string; value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; compact?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} style={{ display: "flex", gap: compact ? 4 : 8, flexWrap: "wrap" }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            style={{ minHeight: compact ? 34 : 40, padding: compact ? "0 12px" : "0 20px", borderRadius: 999, border: "1.5px solid var(--purple)", fontSize: compact ? 14 : 15, fontWeight: 600, whiteSpace: "nowrap", background: on ? "var(--purple)" : "#fff", color: on ? "#fff" : "var(--purple)" }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Save state shared by the four cards. */
function useSave<B, T>(put: (b: B) => Promise<ApiResult<T>>, what: string, done: (d: T) => void, savedNote: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const run = async (body: B) => {
    setBusy(true); setError(null); setNote(null);
    const r = await put(body);
    setBusy(false);
    if (r.ok) { done(r.data); setNote(savedNote); }
    else setError(settingsError(r, what));
  };
  return { busy, error, note, run, fail: (text: string) => { setNote(null); setError(text); } };
}

// ---------- Conversation Pacing (5.3, 5.4, 5.5) ----------

export function ConversationPacing({ readOnly }: { readOnly?: boolean }) {
  const what = "pacing settings";
  const [load, setLoaded] = useSettings(getPacingSettings, "The pacing settings");
  const [form, setForm] = useState<PacingForm | null>(null);
  useEffect(() => { if (load.state === "ready") setForm(pacingForm(load.data)); }, [load]);
  const s = useSave((b: PacingSettings) => putPacingSettings(b), "The pacing settings", setLoaded, "Saved. New pacing applies from the next send.");
  const save = () => {
    if (!form) return;
    const b = pacingBody(form);
    if (b.ok) void s.run(b.body); else s.fail(b.error);
  };
  const set = (p: Partial<PacingForm>) => form && setForm({ ...form, ...p });

  return (
    <SettingsCard title="Conversation Pacing" what={what} load={load} readOnly={readOnly} busy={s.busy} error={s.error} note={s.note} save={save} saveLabel="Save Conversation Pacing">
      {form && <>
        <p style={caption}>The cooldown after each reply, when an agent may send during it, and the guard while a customer is still explaining · Administrator setting</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "14px 24px", alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Switch label="Live Chat Same as WhatsApp" checked={form.sameAsWhatsApp} onChange={(on) => set({ sameAsWhatsApp: on, liveChatPauseSec: on ? "" : form.liveChatPauseSec })}
              help="Live Chat uses Pause Send After a Reply from Chat Timing." />
            <NumberField label="Live Chat Cooldown (Sec)" help="Send pauses this long after a Live Chat reply. From 0 to 120; 0 turns it off." value={form.liveChatPauseSec} min={0} max={120}
              disabled={form.sameAsWhatsApp} onChange={(v) => set({ liveChatPauseSec: v })} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Switch label="Allow Urgent Override" checked={form.overridesAllowed} onChange={(on) => set({ overridesAllowed: on })}
              help="An agent may send during the cooldown after choosing a reason. Each one is recorded." />
            <Switch label="Essential Messages Bypass the Cooldown" checked={form.essentialBypass} onChange={(on) => set({ essentialBypass: on })}
              help="Payment instructions, legal text, or a link or document the customer asked for go out at once." />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Switch label="Burst Guard" checked={form.burstGuard} onChange={(on) => set({ burstGuard: on })}
              help="While the customer is still sending messages, a reply gets one warning first." />
            <NumberField label="Burst Settle Time (Sec)" help="A burst has settled this long after the customer's last message. From 3 to 30." value={form.burstSettleSec} min={3} max={30}
              disabled={!form.burstGuard} onChange={(v) => set({ burstSettleSec: v })} />
          </div>
          <NumberField label="Dependency Alert (Min)" help="A chat waiting on an internal team or an external party turns amber after this time. From 1 to 240." value={form.dependencyAlertMin} min={1} max={240}
            onChange={(v) => set({ dependencyAlertMin: v })} />
        </div>
      </>}
    </SettingsCard>
  );
}

// ---------- Response Validation (5.6) ----------

export function ResponseValidation({ readOnly }: { readOnly?: boolean }) {
  const [load, setLoaded] = useSettings(getValidationSettings, "The response validation settings");
  const [form, setForm] = useState<Record<string, GovernanceAction> | null>(null);
  useEffect(() => { if (load.state === "ready") setForm({ ...load.data.actions }); }, [load]);
  const s = useSave((b: ValidationGovernance) => putValidationSettings(b), "The response validation settings", setLoaded, "Saved. New actions apply from the next check.");
  const changed = load.state === "ready" && form ? changedCriteria(load.data.actions, form).length : 0;

  return (
    <SettingsCard title="Response Validation" what="response validation settings" load={load} readOnly={readOnly} busy={s.busy} error={s.error} note={s.note}
      save={() => form && void s.run({ actions: form as ValidationGovernance["actions"] })} saveLabel={changed > 0 ? `Save Response Validation (${changed})` : "Save Response Validation"}>
      {form && <>
        <p style={caption}>What Airis does when a reply fails a criterion · Guidance lets it go with a note, Warning asks the agent to confirm, Hard Stop refuses it</p>
        <div role="table" aria-label="Response Validation Criteria" style={{ display: "flex", flexDirection: "column" }}>
          <div role="row" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 16, padding: "0 0 6px", borderBottom: "1px solid var(--line)" }}>
            <span role="columnheader" style={{ fontWeight: 700, fontSize: 14 }}>Criterion</span>
            <span role="columnheader" style={{ fontWeight: 700, fontSize: 14 }}>Action</span>
          </div>
          {CRITERIA.map((c) => (
            <div key={c.key} role="row" data-criterion={c.key} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 16, alignItems: "center", padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
              <span role="cell" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                <span style={{ fontWeight: 600, fontSize: 15 }}>{c.label}</span>
                <span style={hint}>{c.caption}</span>
              </span>
              <span role="cell">
                <Choice compact label={c.label} value={form[c.key] ?? "off"} options={ACTION_OPTIONS} onChange={(v) => setForm({ ...form, [c.key]: v })} />
              </span>
            </div>
          ))}
        </div>
        <p style={hint}>Without a model, criteria that need one are shown to the agent as not assessed, never as a pass.</p>
      </>}
    </SettingsCard>
  );
}

// ---------- Message Optimization (5.7) ----------

export function MessageOptimization({ readOnly }: { readOnly?: boolean }) {
  const [load, setLoaded] = useSettings(async () => {
    const r = await getReplyConsolidation();
    return r.ok ? { ...r, data: r.data.mode } : r;
  }, "The message optimization settings");
  const [mode, setMode] = useState<OptimizationMode | null>(null);
  useEffect(() => { if (load.state === "ready") setMode(load.data); }, [load]);
  const s = useSave(async (m: OptimizationMode) => {
    const r = await putReplyConsolidation({ mode: m });
    return r.ok ? { ...r, data: r.data.mode } : r;
  }, "The message optimization settings", setLoaded, "Saved. The new mode applies from the next reply.");
  const current = MODE_OPTIONS.find((o) => o.value === mode);

  return (
    <SettingsCard title="Message Optimization" what="message optimization settings" load={load} readOnly={readOnly} busy={s.busy} error={s.error} note={s.note}
      save={() => mode && void s.run(mode)} saveLabel="Save Message Optimization">
      {mode && <>
        <p style={caption}>{OPTIMIZATION_CAPTION}</p>
        <Choice label="Message Optimization Mode" value={mode} options={MODE_OPTIONS} onChange={setMode} />
        {current && <span style={hint}>{current.caption}</span>}
      </>}
    </SettingsCard>
  );
}

// ---------- WhatsApp Rates (5.7) ----------

export function WhatsAppRates({ readOnly }: { readOnly?: boolean }) {
  const [load, setLoaded] = useSettings(getWhatsAppRates, "The WhatsApp rates");
  const [form, setForm] = useState<RatesForm | null>(null);
  useEffect(() => { if (load.state === "ready") setForm(ratesForm(load.data)); }, [load]);
  const s = useSave((b: WhatsAppRateSettings) => putWhatsAppRates(b), "The WhatsApp rates", setLoaded, "Saved. Savings use the new rate from now on.");

  return (
    <SettingsCard title="WhatsApp Rates" what="WhatsApp rates" load={load} readOnly={readOnly} busy={s.busy} error={s.error} note={s.note}
      save={() => form && void s.run(ratesBody(form))} saveLabel="Save WhatsApp Rates">
      {form && <>
        <p style={caption}>Used to estimate what an avoided service message saves · Shown on the WhatsApp Cost tab</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "12px 24px" }}>
          <NumberField label="Rate per Message (RM)" help="Charged for each service message after the free ones. From 0 to 5." value={form.ratePerMessageRm} step={0.0001} min={0} max={5}
            onChange={(v) => setForm({ ...form, ratePerMessageRm: v })} />
          <NumberField label="Free Messages per Number per Month" help="Service messages each business number sends free each month." value={form.freePerNumberPerMonth} min={0} max={100000}
            onChange={(v) => setForm({ ...form, freePerNumberPerMonth: v })} />
        </div>
      </>}
    </SettingsCard>
  );
}

/** The four cards together, for the Settings screen. */
export function IntelligenceSettings({ readOnly }: { readOnly?: boolean }) {
  return <>
    <ConversationPacing readOnly={readOnly} />
    <ResponseValidation readOnly={readOnly} />
    <MessageOptimization readOnly={readOnly} />
    <WhatsAppRates readOnly={readOnly} />
  </>;
}
