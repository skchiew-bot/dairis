import type { GoldQueueItem } from "@dairis/contracts";
import { Link } from "../../router";
import { StatusPill } from "../../ui";
import { Block, KindChip, SourceChip } from "./parts";
import { dateLabel } from "./goldView";
import type { Load } from "./useLoad";
import { useGoldWorld } from "./goldWorld";

const href = (i: GoldQueueItem) => (i.kind === "playbook" ? `/gold-cases/playbooks/${i.id}` : `/gold-cases/${i.id}`);

/** One list for Gold Cases and Playbooks waiting for review. The API sets the order; items assigned to the signed-in person are listed first. */
export function QueuePage({ queue }: { queue: Load<{ items: GoldQueueItem[] }> }) {
  const world = useGoldWorld();
  if (queue.state === "loading" && !queue.data) return <Block kind="loading" title="Loading the Review Queue" />;
  if (!queue.data) return <Block kind="error" title="Could Not Load the Review Queue" text={queue.error} onRetry={queue.reload} />;
  const items = [...queue.data.items.filter((i) => i.assignedToMe), ...queue.data.items.filter((i) => !i.assignedToMe)];
  if (items.length === 0) return <section className="gc-card"><Block kind="empty" title="Nothing Is Waiting for Review" text="New submissions and revisions appear here." /></section>;
  const mine = items.filter((i) => i.assignedToMe).length;
  return (
    <section className="gc-card" aria-label="Review Queue" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "12px 16px 0" }}><span className="caption">{items.length} waiting · {mine} assigned to you · {world?.caption ?? "Simulated data only"}</span></div>
      <div style={{ overflowX: "auto" }}>
        <table className="gc-tbl">
          <caption className="sr-only">Review Queue</caption>
          <thead><tr><th scope="col">Type</th><th scope="col">ID</th><th scope="col">Title</th><th scope="col">Category › Scenario</th><th scope="col">Source</th><th scope="col">Submitted By</th><th scope="col">Submitted</th><th scope="col">Assigned To</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={`${i.kind}-${i.id}-${i.version}`} data-queue={i.id} data-mine={i.assignedToMe}>
                <td><KindChip kind={i.kind} /></td>
                <td><Link to={href(i)}>{i.id}</Link>{i.isRevision && <> <StatusPill tone="info">Revision</StatusPill></>}</td>
                <td><Link to={href(i)} style={{ fontWeight: 600 }}>{i.title}</Link></td>
                <td>{i.categoryLabel} › {i.scenarioLabel}</td>
                <td>{i.sourceType ? <SourceChip type={i.sourceType} /> : "—"}</td>
                <td>{i.submittedBy}</td>
                <td>{dateLabel(i.submittedAt)}</td>
                <td>{i.assignedReviewer}{i.assignedToMe && <> <StatusPill tone="ok">Assigned to Me</StatusPill></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
