type Props = { checked: boolean; onChange: (on: boolean) => void; label: string; /** Read only: shows the value, cannot be changed. */ disabled?: boolean };

/** Switch with a visible label (Title Case), e.g. "Blinking Alerts". */
export function Toggle({ checked, onChange, label, disabled = false }: Props) {
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: 10, fontWeight: 600, fontSize: 15, cursor: disabled ? "not-allowed" : "pointer" }}>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
        style={{ width: 44, height: 26, borderRadius: 999, border: 0, padding: 3, background: checked ? "var(--purple)" : "var(--line-strong)", display: "flex", justifyContent: checked ? "flex-end" : "flex-start", cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.6 : 1 }}>
        <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#fff" }} />
      </button>
      {label}
    </label>
  );
}
