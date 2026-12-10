import { z } from "zod";

// =====================================================================================
// Agent Activity: focus tracking, Effort to Resolution, struggle detection, channels and
// Agent Monitoring (docs/agent-activity.md). Standalone: this file imports nothing from ./index.
// All durations are whole seconds.
// =====================================================================================

/** The channels a live interaction arrives on. Social messaging is out of scope (Q1 2027 roadmap). */
export const InteractionChannel = z.enum(["whatsapp", "live_chat", "email"]);
export type InteractionChannel = z.infer<typeof InteractionChannel>;

const sec = z.number().int().nonnegative();

// ---------- Channels: inbound routes (docs/agent-activity.md section 7) ----------

/** POST /v1/channels/live-chat/webhook: the web chat widget (played by the simulator) delivers one customer message. */
export const LiveChatWebhook = z.object({
  /** The widget session; one per visitor conversation. */
  sessionId: z.string().min(1).max(64),
  /** Unique per message; a repeat is ignored as a duplicate. */
  messageId: z.string().min(1).max(128),
  /** From the pre-chat form. The customer is matched by phone. */
  customer: z.object({ phone: z.string().min(6).max(32), name: z.string().max(120).optional() }),
  text: z.string().min(1).max(4000),
});
export type LiveChatWebhook = z.infer<typeof LiveChatWebhook>;

/** POST /v1/channels/email/inbound: the mail gateway (played by the simulator) delivers one customer email. Matched by address. */
export const EmailInbound = z.object({
  messageId: z.string().min(1).max(256),
  from: z.string().email(),
  subject: z.string().max(200).default(""),
  text: z.string().min(1).max(20000),
  /** The Message-ID this email answers, if any. */
  inReplyTo: z.string().max(256).optional(),
});
export type EmailInbound = z.infer<typeof EmailInbound>;

/** POST /v1/simulator/email (Simulator mode only; 403 in Live Production; audited simulator.email_requested). Presenter control Customer Sends an Email (Demo). */
export const SimulatorEmailResponse = z.object({ requested: z.literal(true), scenarioId: z.string() });

// ---------- Customer burst and send pause guidance (docs/agent-activity.md section 6) ----------

/** Three or more customer messages within the burst window, with no company message after the first. Live Chat and WhatsApp only. */
export const CustomerBurst = z.object({
  count: z.number().int().min(2),
  firstAt: z.string(),
  lastAt: z.string(),
  /** Sentence case, from agent-activity.yaml, e.g. "The customer sent 4 messages in 20 seconds. Read them all, then answer in one reply." */
  text: z.string(),
  /** While the customer is still explaining: the time the burst counts as settled (last message plus burstSettleSec). Null once settled. */
  settlesAt: z.string().nullable().default(null),
});
export type CustomerBurst = z.infer<typeof CustomerBurst>;

/** While Send is paused: the other assigned chat that has waited longest on the agent. */
export const SendPauseNext = z.object({ chatId: z.string(), customerName: z.string(), channel: InteractionChannel, waitingSince: z.string() });
export type SendPauseNext = z.infer<typeof SendPauseNext>;

// ---------- Focus signals (Workbench and Monitoring to API) ----------

export const FocusSignalKind = z.enum([
  "chat_selected",
  "chat_cleared",
  "app_visible",
  "app_hidden",
  "window_focus",
  "window_blur",
  "input",
  "compose_start",
  "compose_end",
  "heartbeat",
]);
export type FocusSignalKind = z.infer<typeof FocusSignalKind>;

export const FocusSignal = z.object({
  kind: FocusSignalKind,
  /** The chat on screen when the signal fired; null when none is. */
  chatId: z.string().max(64).nullable(),
  /** Browser time. The API clamps it: never in the future, never before the tab's previous signal, at most 10 minutes old. */
  at: z.string().datetime(),
});
export type FocusSignal = z.infer<typeof FocusSignal>;

/** Where the signals came from. workbench: the agent's own screen. monitoring: a Team Lead looking in on a chat. */
export const ActivitySurface = z.enum(["workbench", "monitoring"]);
export type ActivitySurface = z.infer<typeof ActivitySurface>;

/** POST /v1/activity/signals. Only the fact that input happened is sent, never what was typed. */
export const PostActivitySignals = z.object({
  /** One id per browser tab, so two tabs of one person stay apart. */
  tabId: z.string().min(8).max(64),
  surface: ActivitySurface,
  signals: z.array(FocusSignal).min(1).max(200),
});
export type PostActivitySignals = z.infer<typeof PostActivitySignals>;
/** dropped: signals not stored (tracking off, or a chat outside the session's world). */
export const PostActivitySignalsResponse = z.object({ accepted: z.number().int().nonnegative(), dropped: z.number().int().nonnegative() });
export type PostActivitySignalsResponse = z.infer<typeof PostActivitySignalsResponse>;

// ---------- Focus sessions (worked out by the API) ----------

export const FocusEndReason = z.enum(["switched", "cleared", "app_hidden", "window_blur", "stale", "chat_closed", "open"]);
export type FocusEndReason = z.infer<typeof FocusEndReason>;

export const FocusSession = z.object({
  id: z.string(),
  personId: z.string(),
  personName: z.string(),
  role: z.string(),
  surface: ActivitySurface,
  chatId: z.string(),
  channel: InteractionChannel,
  startedAt: z.string(),
  /** Null while the session is open. */
  endedAt: z.string().nullable(),
  endReason: FocusEndReason,
  /** Observed: the chat was on screen, the app visible and focused. */
  focusSec: sec,
  /** Confirmed: input, composing or an API action within the active window. Never more than focusSec. */
  activeSec: sec,
  /** focusSec minus activeSec. */
  inactiveSec: sec,
  composeSec: sec,
  /** An agent reply was delivered or held in this chat during the session. */
  responded: z.boolean(),
  /** Confirmed API actions by this person on this chat during the session. */
  actions: z.number().int().nonnegative(),
});
export type FocusSession = z.infer<typeof FocusSession>;

// ---------- Effort to Resolution (docs/agent-activity.md section 4) ----------

export const EffortBreakdown = z.object({
  /** Effort to Resolution: active handling by every person, de-duplicated within each person, added across people. */
  effortSec: sec,
  focusSec: sec,
  activeSec: sec,
  inactiveFocusSec: sec,
  composeSec: sec,
  /** Total time the customer waited on the company side after assignment: agentWaitSec + internalWaitSec + externalWaitSec. */
  customerWaitSec: sec,
  /** Waiting on the agent (last-message rule or set by hand). */
  agentWaitSec: sec,
  /** Waiting on an internal investigation (another team). */
  internalWaitSec: sec,
  /** Waiting on an external dependency (courier, bank, technician, partner). */
  externalWaitSec: sec,
  waitingOnCustomerSec: sec,
  /** First customer message to assignment. */
  queueSec: sec,
  /** Focus by a Team Lead or QA Reviewer. */
  escalationSec: sec,
  /** Focus by agents other than the assigned agent. */
  multiAgentSec: sec,
  /** First customer message to close, or to now. */
  elapsedSec: sec,
});
export type EffortBreakdown = z.infer<typeof EffortBreakdown>;

/** One span of the chat's wait timeline. Spans never overlap. to is null while it runs. */
export const WaitSpan = z.object({ party: z.enum(["queue", "agent", "internal", "external", "customer"]), from: z.string(), to: z.string().nullable() });
export type WaitSpan = z.infer<typeof WaitSpan>;

// ---------- Struggle detection (docs/agent-activity.md section 5) ----------

export const StruggleLevel = z.enum(["none", "watch", "help"]);
export type StruggleLevel = z.infer<typeof StruggleLevel>;
/** A hypothesis for the Team Lead, never a verdict. */
export const StruggleCause = z.enum(["complexity", "process_friction", "workload", "competency_gap"]);
export type StruggleCause = z.infer<typeof StruggleCause>;

export const StruggleSignal = z.object({
  /** Stable code from agent-activity.yaml, e.g. returns_without_reply. */
  code: z.string(),
  kind: z.enum(["time", "conversation", "quality", "workload"]),
  /** Title Case label, e.g. "Returns Without Replying". */
  label: z.string(),
  /** Sentence case with the figure, e.g. "Opened 4 times since the customer's last message, no reply sent." */
  evidence: z.string(),
});
export type StruggleSignal = z.infer<typeof StruggleSignal>;

export const StruggleAssessment = z.object({
  level: StruggleLevel,
  likelyCause: StruggleCause.nullable(),
  /** Title Case label for likelyCause, e.g. "Complex Case". Null when likelyCause is. */
  likelyCauseLabel: z.string().nullable(),
  signals: z.array(StruggleSignal),
  /** Supportive line for the agent's Airis column. Null at level none, or when agent nudges are off. */
  agentNudge: z.string().nullable(),
  /** Line for the Team Lead. Null at level none. */
  leadNote: z.string().nullable(),
  /** Always set: focus time alone is not a performance judgement. */
  caveat: z.string(),
  /** When the current level began. Null at level none. */
  since: z.string().nullable(),
  ruleVersion: z.number().int().positive(),
});
export type StruggleAssessment = z.infer<typeof StruggleAssessment>;

// ---------- Agent Monitoring (docs/agent-activity.md section 8) ----------

export const PendingParty = z.enum(["agent", "customer", "internal", "external"]);
export type PendingParty = z.infer<typeof PendingParty>;

/** One interaction on Agent Monitoring. Customer names are masked. */
export const InteractionEffort = z.object({
  chatId: z.string(),
  customerName: z.string(),
  channel: InteractionChannel,
  agentId: z.string().nullable(),
  agentName: z.string().nullable(),
  status: z.enum(["queued", "open", "ended"]),
  /** Who the interaction waits on now (docs/behavioral-intelligence.md 5.4). Null when queued or ended. */
  pendingParty: PendingParty.nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
  closeReason: z.string().nullable(),
  effort: EffortBreakdown,
  sessions: z.number().int().nonnegative(),
  sessionsWithoutResponse: z.number().int().nonnegative(),
  responses: z.number().int().nonnegative(),
  /** People with this chat on screen now. */
  focusedNow: z.array(z.object({ personId: z.string(), personName: z.string(), since: z.string() })),
  sendPausedUntil: z.string().nullable(),
  struggle: StruggleAssessment,
});
export type InteractionEffort = z.infer<typeof InteractionEffort>;

/** GET /v1/monitoring/chats/{id}. */
export const InteractionEffortDetail = InteractionEffort.extend({
  timeline: z.array(FocusSession),
  waits: z.array(WaitSpan),
});
export type InteractionEffortDetail = z.infer<typeof InteractionEffortDetail>;

export const AppState = z.enum(["focused", "visible_unfocused", "hidden", "not_seen"]);
export type AppState = z.infer<typeof AppState>;

export const AgentDayFigures = z.object({
  focusSec: sec,
  activeSec: sec,
  inactiveFocusSec: sec,
  composeSec: sec,
  sessions: z.number().int().nonnegative(),
  sessionsWithoutResponse: z.number().int().nonnegative(),
  switches: z.number().int().nonnegative(),
  /** Switches per hour of focus, one decimal. 0 with under one minute of focus. */
  switchesPerHour: z.number().nonnegative(),
  /** Sessions that ended because the app was hidden or the window lost focus. */
  focusLosses: z.number().int().nonnegative(),
  responses: z.number().int().nonnegative(),
});
export type AgentDayFigures = z.infer<typeof AgentDayFigures>;

/** Cooldown effectiveness (docs/behavioral-intelligence.md section 5.3): did agents use the cooldown to attend to other customers? */
export const PacingFigures = z.object({
  pauses: z.number().int().nonnegative(),
  /** Pauses during which the agent opened another chat. */
  redirected: z.number().int().nonnegative(),
  /** Pauses during which the agent replied to another customer who was waiting. */
  servedOther: z.number().int().nonnegative(),
  overrides: z.number().int().nonnegative(),
  essentialBypasses: z.number().int().nonnegative(),
  /** redirected / pauses, 0 to 1, two decimals; 0 when there are no pauses. */
  redirectRate: z.number().min(0).max(1),
  /** Longest wait among the agent's other customers when the pause began, and when it ended, averaged over pauses that had another customer waiting. */
  avgOtherWaitAtStartSec: sec,
  avgOtherWaitAtEndSec: sec,
});
export type PacingFigures = z.infer<typeof PacingFigures>;
export const EMPTY_PACING: PacingFigures = { pauses: 0, redirected: 0, servedOther: 0, overrides: 0, essentialBypasses: 0, redirectRate: 0, avgOtherWaitAtStartSec: 0, avgOtherWaitAtEndSec: 0 };

/** Proactive assistance (docs/behavioral-intelligence.md 5.8): offers Airis made today, and what the agent did with them (airis.assist_feedback). */
export const AssistFigures = z.object({
  offered: z.number().int().nonnegative(),
  opened: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
  dismissed: z.number().int().nonnegative(),
});
export type AssistFigures = z.infer<typeof AssistFigures>;
export const EMPTY_ASSIST: AssistFigures = { offered: 0, opened: 0, used: 0, dismissed: 0 };

export const AgentActivity = z.object({
  agentId: z.string(),
  name: z.string(),
  role: z.string(),
  team: z.string(),
  status: z.enum(["available", "offline"]),
  appState: AppState,
  lastSeenAt: z.string().nullable(),
  currentChat: z.object({ chatId: z.string(), customerName: z.string(), channel: InteractionChannel, since: z.string() }).nullable(),
  slots: z.object({ used: z.number().int().nonnegative(), max: z.number().int().nonnegative() }),
  today: AgentDayFigures,
  /** Open interactions of this agent at level help, and at level watch. */
  needsHelp: z.number().int().nonnegative(),
  watch: z.number().int().nonnegative(),
  /** Today's cooldowns and what the agent did during them. */
  pacing: PacingFigures.default(EMPTY_PACING),
  /** Today's proactive assistance offers on this agent's chats and the agent's feedback. */
  assist: AssistFigures.default(EMPTY_ASSIST),
});
export type AgentActivity = z.infer<typeof AgentActivity>;

export const ChannelEffort = z.object({
  channel: InteractionChannel,
  open: z.number().int().nonnegative(),
  ended: z.number().int().nonnegative(),
  avgEffortSec: sec,
  avgFocusSec: sec,
  avgElapsedSec: sec,
  avgCustomerWaitSec: sec,
});
export type ChannelEffort = z.infer<typeof ChannelEffort>;

export const ActivityFeedItem = z.object({
  at: z.string(),
  personName: z.string(),
  kind: z.enum(["opened", "switched", "app_hidden", "window_blur", "returned", "replied", "struggle", "stale"]),
  /** Sentence case, e.g. "Chiew switched from Nadia to Mei Ling." */
  text: z.string(),
  chatId: z.string().nullable(),
});
export type ActivityFeedItem = z.infer<typeof ActivityFeedItem>;

/** GET /v1/monitoring/overview. scope team needs monitoring.view_team; everyone else sees self. */
export const MonitoringOverview = z.object({
  generatedAt: z.string(),
  scope: z.enum(["team", "self"]),
  world: z.enum(["telco", "ewallet"]),
  trackingEnabled: z.boolean(),
  totals: z.object({
    agentsOnline: z.number().int().nonnegative(),
    openInteractions: z.number().int().nonnegative(),
    openByChannel: z.object({ whatsapp: z.number().int().nonnegative(), live_chat: z.number().int().nonnegative(), email: z.number().int().nonnegative() }),
    focusSec: sec,
    activeSec: sec,
    inactiveFocusSec: sec,
    sessionsWithoutResponse: z.number().int().nonnegative(),
    switchesPerHour: z.number().nonnegative(),
    needsHelp: z.number().int().nonnegative(),
    customersWaiting: z.number().int().nonnegative(),
    longestWaitSec: sec,
  }),
  agents: z.array(AgentActivity),
  /** Open first (help, then watch, then longest wait), then ended today, newest first. */
  interactions: z.array(InteractionEffort),
  channels: z.array(ChannelEffort),
  /** Cooldown effectiveness across the agents in scope. */
  pacing: PacingFigures.default(EMPTY_PACING),
  /** Proactive assistance across the agents in scope. */
  assist: AssistFigures.default(EMPTY_ASSIST),
  /** Newest first, at most 30. */
  recent: z.array(ActivityFeedItem).max(30),
  /** Always on screen. */
  caveat: z.string(),
});
export type MonitoringOverview = z.infer<typeof MonitoringOverview>;

// ---------- Settings (administrator) ----------

/** GET and PUT /v1/settings/activity. A change writes audit settings.updated. With tracking off the Workbench sends nothing and the API drops signals. */
export const ActivitySettings = z.object({ trackingEnabled: z.boolean(), agentNudges: z.boolean() });
export type ActivitySettings = z.infer<typeof ActivitySettings>;
export const ActivitySettingsUpdate = ActivitySettings.partial();
export const ACTIVITY_DEFAULTS: ActivitySettings = { trackingEnabled: true, agentNudges: true };
