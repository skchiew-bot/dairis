import { useCallback, useEffect, useState } from "react";
import type { Event } from "@dairis/contracts";
import "../shared/shared.css";
import "../workbench/workbench.css";
import "./goldcases.css";
import { getGoldQueue, getGoldWorld } from "../../api/client";
import { useSession } from "../../api/session";
import { useEventStream } from "../../api/events";
import { Link, navigate } from "../../router";
import { ScreenHeader } from "../../shell/ScreenHeader";
import { ApiBarConnected } from "../../shell/ApiBarConnected";
import { PageTitle } from "../shared/Parts";
import { Library } from "./Library";
import { GoldCaseDetailPage } from "./GoldCaseDetail";
import { SubmitForm } from "./SubmitForm";
import { QueuePage } from "./QueuePage";
import { PlaybooksList } from "./PlaybooksList";
import { PlaybookDetailPage } from "./PlaybookDetail";
import { PlaybookEditor } from "./PlaybookEditor";
import { useLoad } from "./useLoad";
import { GoldWorldContext } from "./goldWorld";

export type Route =
  | { page: "library" } | { page: "new" } | { page: "queue" } | { page: "playbooks" } | { page: "playbook-new" }
  | { page: "playbook"; id: string } | { page: "case"; id: string };

/** The routes in docs/gold-cases.md section 8, plus /gold-cases/queue for the Review Queue. */
export function parseRoute(path: string): Route {
  const p = path.replace(/\/+$/, "");
  if (p === "/gold-cases") return { page: "library" };
  if (p === "/gold-cases/new") return { page: "new" };
  if (p === "/gold-cases/queue") return { page: "queue" };
  if (p === "/gold-cases/playbooks") return { page: "playbooks" };
  if (p === "/gold-cases/playbooks/new") return { page: "playbook-new" };
  const pb = /^\/gold-cases\/playbooks\/([^/]+)$/.exec(p);
  if (pb) return { page: "playbook", id: decodeURIComponent(pb[1]) };
  const gc = /^\/gold-cases\/([^/]+)$/.exec(p);
  if (gc) return { page: "case", id: decodeURIComponent(gc[1]) };
  return { page: "library" };
}

export function GoldCases({ path }: { path: string }) {
  const session = useSession();
  useEffect(() => { if (!session) navigate("/"); }, [session]);
  if (!session) return null;
  return <Screen path={path} agentId={session.agentId} token={session.token} permissions={session.permissions ?? []} />;
}

function Screen({ path, agentId, token, permissions }: { path: string; agentId: string; token: string; permissions: string[] }) {
  const route = parseRoute(path);
  const [bump, setBump] = useState(0);
  const queue = useLoad(getGoldQueue, "queue", bump);
  const world = useLoad(getGoldWorld, "world");
  const onEvent = useCallback((e: Event) => { if (e.type === "guidance.updated") setBump((n) => n + 1); }, []);
  const stream = useEventStream(token, agentId, onEvent);
  const refresh = useCallback(() => { setBump((n) => n + 1); queue.reload(); }, [queue]);
  const mine = (kind: "gold_case" | "playbook", id: string) => !!queue.data?.items.some((i) => i.kind === kind && i.id === id && i.assignedToMe);
  const count = queue.data?.items.length ?? null;
  const tab = route.page === "queue" ? "queue" : route.page === "playbooks" || route.page === "playbook" || route.page === "playbook-new" ? "playbooks" : "library";
  const can = { submit: permissions.includes("gold_case.submit"), review: permissions.includes("gold_case.review") };

  return (
    <GoldWorldContext.Provider value={world.data}>
    <div className="gc-root">
      <ScreenHeader />
      <PageTitle title="Gold Cases" />
      <div className="gc-scroll">
        <nav aria-label="Gold Cases Sections" className="gc-subnav">
          <Link to="/gold-cases" aria-current={tab === "library" ? "page" : undefined}>Library</Link>
          <Link to="/gold-cases/queue" aria-current={tab === "queue" ? "page" : undefined}>
            Review Queue{count !== null && <span className="gc-count" aria-label={`${count} waiting`}>{count}</span>}
          </Link>
          <Link to="/gold-cases/playbooks" aria-current={tab === "playbooks" ? "page" : undefined}>Playbooks</Link>
        </nav>
        {route.page === "library" && <Library can={can} refreshKey={bump} />}
        {route.page === "new" && <SubmitForm can={can} onDone={refresh} />}
        {route.page === "queue" && <QueuePage queue={queue} />}
        {route.page === "case" && <GoldCaseDetailPage key={route.id} id={route.id} can={can} assignedToMe={mine("gold_case", route.id)} refreshKey={bump} onChanged={refresh} />}
        {route.page === "playbooks" && <PlaybooksList can={can} refreshKey={bump} />}
        {route.page === "playbook-new" && <PlaybookEditor can={can} onDone={refresh} />}
        {route.page === "playbook" && <PlaybookDetailPage key={route.id} id={route.id} can={can} assignedToMe={mine("playbook", route.id)} refreshKey={bump} onChanged={refresh} />}
      </div>
      <ApiBarConnected stream={stream} />
    </div>
    </GoldWorldContext.Provider>
  );
}

export type Can = { submit: boolean; review: boolean };
