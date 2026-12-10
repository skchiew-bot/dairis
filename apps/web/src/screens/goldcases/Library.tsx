import { useEffect, useState } from "react";
import { getGoldTaxonomy, listGoldCases } from "../../api/client";
import { Link } from "../../router";
import { Button } from "../../ui";
import type { Can } from "./GoldCases";
import { Block, SourceChip, StatusPills } from "./parts";
import { SOURCE_TYPE_OPTIONS, STATUS_OPTIONS, dateLabel, relevanceOf, relevanceView, type RelevanceView } from "./goldView";
import { StatusPill } from "../../ui";

/** 5.9: Review Due when the API marks a case not current, and the reasons when it scored relevance. Nothing when it sent none. */
function RelevanceNote({ r }: { r: RelevanceView | null }) {
  if (!r) return null;
  return (
    <span data-relevance style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 4 }}>
      {r.reviewDue && <span data-review-due><StatusPill tone="watch">Review Due</StatusPill>{r.reviewNote && <span className="caption" style={{ marginLeft: 6 }}>{r.reviewNote}</span>}</span>}
      {r.reasons.length > 0 && <span className="caption" title={r.reasons.join(" · ")}>{`${r.score} · ${r.reasons[0]}${r.reasons.length > 1 ? ` · ${r.reasons.length - 1} more` : ""}`}</span>}
    </span>
  );
}
import { useLoad } from "./useLoad";

/** Library: search, three filters and a table. Everything shown is what the API returns. */
export function Library({ can, refreshKey }: { can: Can; refreshKey: number }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [sourceType, setSourceType] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const tax = useLoad(getGoldTaxonomy, "taxonomy");
  const list = useLoad(() => listGoldCases({ q: debounced, categoryId, sourceType, status }), `${debounced}|${categoryId}|${sourceType}|${status}`, refreshKey);
  const filtered = !!(debounced || categoryId || sourceType || status);
  const items = list.data?.items ?? [];

  return (
    <>
      <section className="gc-card" aria-label="Filters">
        <div className="gc-toolbar">
          <div className="gc-field" style={{ flex: "1 1 260px" }}>
            <label htmlFor="gc-q">Search Gold Cases</label>
            <input id="gc-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by ID, title or handling" />
          </div>
          <div className="gc-field" style={{ flex: "0 1 200px" }}>
            <label htmlFor="gc-cat">Category</label>
            <select id="gc-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">All Categories</option>
              {tax.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </div>
          <div className="gc-field" style={{ flex: "0 1 220px" }}>
            <label htmlFor="gc-src">Source Type</label>
            <select id="gc-src" value={sourceType} onChange={(e) => setSourceType(e.target.value)}>
              <option value="">All Source Types</option>
              {SOURCE_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div className="gc-field" style={{ flex: "0 1 180px" }}>
            <label htmlFor="gc-status">Status</label>
            <select id="gc-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All Statuses</option>
              {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          {can.submit && <Link to="/gold-cases/new" style={{ textDecoration: "none" }}><span className="gc-newbtn" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 18px", borderRadius: 8, background: "var(--purple)", color: "#fff", fontWeight: 600, fontSize: 15 }}>New Submission</span></Link>}
        </div>
      </section>
      <section className="gc-card" aria-label="Gold Case Library" style={{ padding: 0, overflow: "hidden" }}>
        {list.state === "loading" && !list.data && <Block kind="loading" title="Loading Gold Cases" />}
        {list.state === "error" && !list.data && <Block kind="error" title={list.unavailable ? "Gold Cases Are Not Available Yet" : "Could Not Load Gold Cases"} text={list.error} onRetry={list.reload} />}
        {list.data && items.length === 0 && (
          <Block kind="empty" title={filtered ? "No Gold Cases Match" : "No Gold Cases Yet"} text={filtered ? "Try a different search or clear a filter." : "Approved examples of good handling appear here."}
            onRetry={undefined} />
        )}
        {list.data && filtered && items.length === 0 && <div style={{ textAlign: "center", paddingBottom: 16 }}><Button variant="secondary" onClick={() => { setQ(""); setCategoryId(""); setSourceType(""); setStatus(""); }}>Clear Filters</Button></div>}
        {items.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <table className="gc-tbl">
              <caption className="sr-only">Gold Cases</caption>
              <thead><tr><th scope="col">ID</th><th scope="col">Title</th><th scope="col">Category › Scenario</th><th scope="col">Source</th><th scope="col">Status</th><th scope="col">Submitted By</th><th scope="col">Approved By</th><th scope="col">Last Approved</th><th scope="col">Review Notes</th></tr></thead>
              <tbody>
                {items.map((g) => (
                  <tr key={g.id} data-gc={g.id}>
                    <td><Link to={`/gold-cases/${g.id}`}>{g.id}</Link></td>
                    <td><Link to={`/gold-cases/${g.id}`} style={{ fontWeight: 600 }}>{g.title}</Link></td>
                    <td>{g.categoryLabel} › {g.scenarioLabel}</td>
                    <td><SourceChip type={g.sourceType} /></td>
                    <td>
                      <StatusPills status={g.status} revisionPending={g.revisionPending} />
                      <RelevanceNote r={relevanceView(relevanceOf(g))} />
                    </td>
                    <td>{g.submittedBy}</td>
                    <td>{g.approvedBy ?? "—"}</td>
                    <td>{dateLabel(g.lastApprovedAt)}</td>
                    <td style={{ maxWidth: 260 }}>{g.reviewNotes ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {list.data && <span className="caption">{list.data.total} {list.data.total === 1 ? "Gold Case" : "Gold Cases"} · Simulated data only</span>}
    </>
  );
}
