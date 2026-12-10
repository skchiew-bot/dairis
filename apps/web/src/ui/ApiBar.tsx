/** correlationId: the x-correlation-id the API answered with, so a call can be looked up in GET /v1/observability/trace/{id}. */
export type ApiCall = { method: string; path: string; status?: number; body?: string; correlationId?: string };
type Props = { last?: ApiCall | null };

/** Shell only: shows the last call and its response as text. The caller supplies the data. */
export function ApiBar({ last }: Props) {
  return (
    <footer aria-label="Airis API" style={{ background: "var(--grey-100)", borderTop: "1px solid var(--line)", padding: "8px 16px", display: "flex", gap: 12, alignItems: "baseline", fontSize: 13, fontFamily: "inherit", fontVariantNumeric: "tabular-nums", color: "var(--ink)", overflow: "hidden" }}>
      <strong style={{ fontFamily: "var(--font-sans)", color: "var(--purple)", whiteSpace: "nowrap" }}>Airis API</strong>
      {last ? (
        <>
          <span style={{ whiteSpace: "nowrap", flex: "none" }}>{last.method} {last.path}</span>
          {last.status !== undefined && <span style={{ flex: "none" }}>Status {last.status}</span>}
          {last.body && <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: "var(--ink-muted)", minWidth: 0 }}>{last.body}</span>}
          {last.correlationId && <span data-testid="api-correlation-id" title="Correlation Id" style={{ marginLeft: "auto", flex: "none", whiteSpace: "nowrap", color: "var(--ink-muted)" }}>{last.correlationId}</span>}
        </>
      ) : (
        <span style={{ fontFamily: "var(--font-sans)", color: "var(--ink-muted)" }}>No calls yet</span>
      )}
    </footer>
  );
}
