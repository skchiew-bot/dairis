import { useEffect, useMemo, useState } from "react";
import type { ActivityFeedItem, AgentActivity, ChannelEffort, InteractionEffort, MonitoringOverview } from "@dairis/contracts";
import "../shared/shared.css";
import "../quality/quality.css";
import "./monitoring.css";
import { downloadMonitoringReport } from "../../api/client";
import { useEventStream } from "../../api/events";
import { useSession } from "../../api/session";
import { navigate } from "../../router";
import { ApiBarConnected } from "../../shell/ApiBarConnected";
import { ScreenHeader } from "../../shell/ScreenHeader";
import { Button, StatusPill } from "../../ui";
import { PageTitle, Unavailable } from "../shared/Parts";
import { timeLabel, timeLabelSeconds } from "../shared/load";
import { useNow } from "../workbench/Inbox";
import { ChannelIcon } from "../workbench/icons";
import { StateMessage } from "../workbench/StateMessage";
import { EffortBar, EffortLegend } from "./EffortBar";
import { InteractionDrawer } from "./InteractionDrawer";
import {
  AGENT_STATUS, APP_STATE, CHANNEL_LABEL, columnPct, effortScale, elapsedLabel, filterInteractions, kpiTiles, liveSeconds, pendingLabel, pendingTone, perHour,
  secondsBetween, secondsUntil, sectionTitles, sessionsLabel, struggleView, type InteractionFilter, type KpiTile,
} from "./monitoringView";
import { useMonitoring } from "./useMonitoring";
import { CooldownEffectiveness } from "./CooldownEffectiveness";
import { AssistOffers } from "./AssistOffers";

export function Monitoring() {
  const session = useSession();
  useEffect(() => { if (!session) navigate("/"); }, [session]);
  if (!session) return null;
  return <Screen agentId={session.agentId} token={session.token} />;
}

function Screen({ agentId, token }: { agentId: string; token: string }) {
  const m = useMonitoring();
  const stream = useEventStream(token, agentId, m.onEvent);
  const { refetchAll } = m;
  useEffect(() => { if (stream === "open") refetchAll(); }, [stream, refetchAll]);
  const now = useNow();
  const o = m.overview.data;
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true); setNote(null);
    const r = await downloadMonitoringReport();
    setBusy(false);
    setNote(r.ok ? "Report downloaded." : r.error ?? "The report did not download.");
  };
  const row = o && m.selectedId ? o.interactions.find((i) => i.chatId === m.selectedId) ?? null : null;

  return (
    <div className="q-root mon-root">
      <ScreenHeader />
      <PageTitle title="Agent Monitoring">
        {o && <span className="pill-info">{o.scope === "team" ? "Team View" : "Your Own Figures"}</span>}
        {o && <span className="caption" style={{ fontVariantNumeric: "tabular-nums" }}>Updated {timeLabelSeconds(o.generatedAt)}</span>}
        <span style={{ flex: 1 }} />
        {note && <span role="status" className="caption" style={{ fontWeight: 600 }}>{note}</span>}
        <Button variant="secondary" disabled={busy} onClick={() => void download()} style={{ borderRadius: 999, padding: "0 18px", minHeight: 40 }}>Download Report (CSV)</Button>
      </PageTitle>
      <div className="q-scroll">
        {!o && m.overview.state === "loading" && <StateMessage kind="loading" title="Loading Agent Monitoring" text="One moment while the figures load." />}
        {!o && (m.overview.state === "unavailable" || m.overview.state === "error") && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
            <Unavailable what="Agent Monitoring" unavailable={m.overview.state === "unavailable"} error={m.overview.error} />
            <Button variant="secondary" onClick={() => void m.retryOverview()} style={{ borderRadius: 999 }}>Retry</Button>
          </div>
        )}
        {o && <Overview o={o} now={now} onOpen={m.open} />}
      </div>
      {o && m.selectedId && (
        <InteractionDrawer row={row} detail={m.detail} scope={o.scope} generatedAt={o.generatedAt} lookInOpen={m.lookInOpen} onLookIn={m.setLookInOpen}
          transcript={m.transcript} now={now} onClose={m.close} />
      )}
      <ApiBarConnected stream={stream} />
    </div>
  );
}

function Overview({ o, now, onOpen }: { o: MonitoringOverview; now: number; onOpen: (chatId: string, lookIn?: boolean) => void }) {
  const titles = sectionTitles(o.scope);
  const tiles = kpiTiles(o, now);
  return (
    <>
      <div role="note" data-caveat className="mon-caveat">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none", marginTop: 2 }}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.01" /></svg>
        <span>{o.caveat}</span>
      </div>
      {!o.trackingEnabled && (
        <div role="status" className="mon-off">Focus tracking is off · Figures stop at the moment it was switched off · An administrator can switch it on in Settings</div>
      )}
      <section aria-label={titles.kpis} className="mon-kpis" style={{ gridTemplateColumns: `repeat(${tiles.length}, minmax(0, 1fr))` }}>
        {tiles.map((t) => <Kpi key={t.key} t={t} />)}
      </section>
      <section className="q-panel" aria-label={titles.agents}>
        <h2>{titles.agents}</h2>
        <Agents agents={o.agents} scope={o.scope} now={now} onOpen={onOpen} />
      </section>
      <Interactions o={o} title={titles.interactions} now={now} onOpen={onOpen} />
      <CooldownEffectiveness o={o} />
      <AssistOffers o={o} />
      <div className="q-grid">
        <section className="q-panel" aria-label={titles.channels}>
          <h2>{titles.channels}</h2>
          <Channels channels={o.channels} />
        </section>
        <section className="q-panel" aria-label={titles.recent}>
          <h2>{titles.recent}</h2>
          <Recent items={o.recent} onOpen={onOpen} />
        </section>
      </div>
    </>
  );
}

function Kpi({ t }: { t: KpiTile }) {
  return (
    <div className="tile mon-tile" data-kpi={t.key}>
      <span className="tile-k">{t.label}</span>
      <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <strong className="mon-kpi-value">{t.value}</strong>
        {t.status && <StatusPill tone={t.status.tone} blink={t.status.blink}>{t.status.label}</StatusPill>}
      </span>
      <span className="tile-note">{t.note}</span>
    </div>
  );
}

const Channel = ({ c }: { c: keyof typeof CHANNEL_LABEL }) => (
  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}><ChannelIcon channel={c} size={13} />{CHANNEL_LABEL[c]}</span>
);

function Agents({ agents, scope, now, onOpen }: { agents: AgentActivity[]; scope: "team" | "self"; now: number; onOpen: (chatId: string) => void }) {
  if (agents.length === 0) return <p className="caption" style={{ margin: 0 }}>{scope === "team" ? "No agents in this team yet." : "No activity recorded for you yet today."}</p>;
  return (
    <div className="wa-scroll">
      <table className="q-tbl wa-tbl mon-tbl">
        <thead>
          <tr>
            <th>Agent</th><th>Status</th><th>App</th><th>On Screen Now</th><th className="q-num">Slots</th>
            <th className="q-num">Focus</th><th className="q-num">Active</th><th className="q-num">Inactive</th><th className="q-num">Sessions</th>
            <th className="q-num">Switches per Hour</th><th className="q-num">Focus Losses</th><th>Help Flags</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => {
            const app = APP_STATE[a.appState];
            const st = AGENT_STATUS[a.status];
            return (
              <tr key={a.agentId} data-agent={a.agentId}>
                <td><strong>{a.name}</strong><div className="caption">{a.role} · {a.team}</div></td>
                <td><StatusPill tone={st.tone}>{st.label}</StatusPill></td>
                <td><StatusPill tone={app.tone}>{app.label}</StatusPill>{a.appState !== "focused" && a.lastSeenAt && <div className="caption">Last seen {timeLabel(a.lastSeenAt)}</div>}</td>
                <td>
                  {a.currentChat ? (
                    <>
                      <button type="button" className="mon-link" onClick={() => onOpen(a.currentChat!.chatId)} aria-label={`Open details for ${a.currentChat.customerName}`} style={{ whiteSpace: "nowrap" }}>{a.currentChat.customerName}</button>
                      <div className="caption" style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{CHANNEL_LABEL[a.currentChat.channel]} · For {elapsedLabel(secondsBetween(a.currentChat.since, now))}</div>
                    </>
                  ) : <span className="caption">No chat on screen</span>}
                </td>
                <td className="q-num">{a.slots.used} of {a.slots.max}</td>
                <td className="q-num">{elapsedLabel(a.today.focusSec)}</td>
                <td className="q-num">{elapsedLabel(a.today.activeSec)}</td>
                <td className="q-num">{elapsedLabel(a.today.inactiveFocusSec)}</td>
                <td className="q-num">{sessionsLabel(a.today.sessions, a.today.sessionsWithoutResponse)}</td>
                <td className="q-num">{perHour(a.today.switchesPerHour)}</td>
                <td className="q-num">{a.today.focusLosses}</td>
                <td>
                  <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {a.needsHelp > 0 && <StatusPill tone="critical" blink>{`${a.needsHelp} Needs Help`}</StatusPill>}
                    {a.watch > 0 && <StatusPill tone="watch">{`${a.watch} Watch`}</StatusPill>}
                    {a.needsHelp === 0 && a.watch === 0 && <span className="caption">None</span>}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const FILTERS: { id: InteractionFilter; label: string }[] = [{ id: "open", label: "Open" }, { id: "ended", label: "Ended Today" }, { id: "all", label: "All" }];

function Interactions({ o, title, now, onOpen }: { o: MonitoringOverview; title: string; now: number; onOpen: (chatId: string, lookIn?: boolean) => void }) {
  const [filter, setFilter] = useState<InteractionFilter>("open");
  const rows = filterInteractions(o.interactions, filter);
  const scale = useMemo(() => effortScale(o.interactions.map((i) => i.effort)), [o.interactions]);
  const team = o.scope === "team";
  const count = (f: InteractionFilter) => filterInteractions(o.interactions, f).length;
  return (
    <section className="q-panel" aria-label={title}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h2>{title}</h2>
        <div role="radiogroup" aria-label="Show Interactions" className="mon-filter">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} onClick={() => setFilter(f.id)}>{`${f.label} (${count(f.id)})`}</button>
          ))}
        </div>
      </div>
      <EffortLegend />
      {rows.length === 0 ? <p className="caption" style={{ margin: 0 }}>{filter === "ended" ? "No interactions ended today." : "No open interactions right now."}</p> : (
        <div className="wa-scroll">
          <table className="q-tbl wa-tbl mon-tbl">
            <thead>
              <tr>
                <th>Customer</th><th>Channel</th>{team && <th>Agent</th>}<th>Waiting On</th><th className="q-num">Elapsed</th>
                <th>Effort to Resolution</th><th className="q-num">Sessions</th><th className="q-num">Cooldown</th><th>Struggle</th>{team && <th><span className="sr-only">Look In</span></th>}
              </tr>
            </thead>
            <tbody>{rows.map((i) => <InteractionRow key={i.chatId} i={i} o={o} scale={scale} now={now} team={team} onOpen={onOpen} />)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function InteractionRow({ i, o, scale, now, team, onOpen }: { i: InteractionEffort; o: MonitoringOverview; scale: number; now: number; team: boolean; onOpen: (chatId: string, lookIn?: boolean) => void }) {
  const pill = struggleView(i.struggle.level);
  const cooldown = secondsUntil(i.sendPausedUntil, now);
  const signals = i.struggle.signals.map((s) => s.label);
  return (
    <tr data-interaction={i.chatId} data-level={i.struggle.level}>
      <td>
        <button type="button" className="mon-link" onClick={() => onOpen(i.chatId)} aria-label={`Open details for ${i.customerName}`}><strong>{i.customerName}</strong></button>
        {i.focusedNow.length > 0 && (
          <div className="caption" style={{ fontVariantNumeric: "tabular-nums" }}>On screen: {i.focusedNow.map((f) => `${f.personName} ${elapsedLabel(secondsBetween(f.since, now))}`).join(", ")}</div>
        )}
      </td>
      <td><Channel c={i.channel} /></td>
      {team && <td>{i.agentName ?? <span className="caption">Not assigned</span>}</td>}
      <td><StatusPill tone={pendingTone(i)}>{pendingLabel(i)}</StatusPill></td>
      <td className="q-num">{elapsedLabel(liveSeconds(i.effort.elapsedSec, o.generatedAt, now, i.status !== "ended"))}</td>
      <td className="mon-effort-cell">
        <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{elapsedLabel(i.effort.effortSec)}</span>
        <EffortBar effort={i.effort} scale={scale} />
      </td>
      <td className="q-num">{sessionsLabel(i.sessions, i.sessionsWithoutResponse)}</td>
      <td className="q-num">{cooldown > 0 ? elapsedLabel(cooldown) : "–"}</td>
      <td className="wrap" style={{ minWidth: 150 }}>
        {pill ? <StatusPill tone={pill.tone} blink={pill.blink}>{pill.label}</StatusPill> : <span className="caption">None</span>}
        {signals.length > 0 && <div className="caption" title={signals.join(", ")}>{signals.slice(0, 2).join(", ")}{signals.length > 2 ? ` and ${signals.length - 2} more` : ""}</div>}
      </td>
      {team && <td><Button variant="secondary" onClick={() => onOpen(i.chatId, true)} aria-label={`Look In on ${i.customerName}`} style={{ minHeight: 34, borderRadius: 999, padding: "0 14px", fontSize: 14 }}>Look In</Button></td>}
    </tr>
  );
}

function Channels({ channels }: { channels: ChannelEffort[] }) {
  if (channels.length === 0) return <p className="caption" style={{ margin: 0 }}>No interactions on any channel yet today.</p>;
  const cols: { key: "avgEffortSec" | "avgFocusSec" | "avgElapsedSec" | "avgCustomerWaitSec"; label: string }[] = [
    { key: "avgEffortSec", label: "Average Effort" }, { key: "avgFocusSec", label: "Average Focus" },
    { key: "avgElapsedSec", label: "Average Elapsed" }, { key: "avgCustomerWaitSec", label: "Average Customer Wait" },
  ];
  return (
    <>
      <span className="caption">Averages per interaction today · Each bar is against the longest in its column</span>
      <div className="wa-scroll">
        <table className="q-tbl wa-tbl mon-tbl">
          <thead><tr><th>Channel</th><th className="q-num">Open</th><th className="q-num">Ended</th>{cols.map((c) => <th key={c.key} className="q-num">{c.label}</th>)}</tr></thead>
          <tbody>
            {channels.map((ch) => (
              <tr key={ch.channel} data-channel-row={ch.channel}>
                <td><Channel c={ch.channel} /></td>
                <td className="q-num">{ch.open}</td>
                <td className="q-num">{ch.ended}</td>
                {cols.map((c) => (
                  <td key={c.key} className="q-num">
                    <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3 }}>
                      {elapsedLabel(ch[c.key])}
                      <span aria-hidden="true" className="mon-databar"><span style={{ width: `${columnPct(ch[c.key], channels.map((x) => x[c.key]))}%` }} /></span>
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const FEED_DOT: Record<ActivityFeedItem["kind"], string> = {
  opened: "var(--purple)", switched: "#B9ADEB", app_hidden: "#878789", window_blur: "#878789", returned: "var(--status-ok-strong)",
  replied: "var(--status-ok-strong)", struggle: "var(--status-watch-strong)", stale: "#878789",
};

function Recent({ items, onOpen }: { items: ActivityFeedItem[]; onOpen: (chatId: string) => void }) {
  if (items.length === 0) return <p className="caption" style={{ margin: 0 }}>Nothing yet. Activity appears here as chats are opened, switched and answered.</p>;
  return (
    <ol className="mon-feed">
      {items.map((it, n) => (
        <li key={`${it.at}-${n}`} data-feed={it.kind}>
          <span aria-hidden="true" className="mon-dot" style={{ background: FEED_DOT[it.kind] }} />
          <span className="caption" style={{ fontVariantNumeric: "tabular-nums", minWidth: 78 }}>{timeLabelSeconds(it.at)}</span>
          {it.chatId ? <button type="button" className="mon-link" onClick={() => onOpen(it.chatId!)}>{it.text}</button> : <span>{it.text}</span>}
        </li>
      ))}
    </ol>
  );
}
