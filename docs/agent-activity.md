# Agent Activity: Focus, Effort to Resolution, Struggle and Monitoring

Asked for by the demo owner on 10 Dec 2026 ("Daisy and Airis: Real-Time Behavioral Intelligence and Functional Product Demo"), plus a reporting dashboard that shows the real monitoring of agent activity. The brief arrived cut off after section 5.3 ("Display remaining cooldown"); everything after that point still needs to be sent.

## 1. Where This Is Built

The brief asks for the real Daisy and Airis platforms. In this repository that means the `dairis` platform itself: a real API, database, event stream and simulator, with Airis inside a Daisy-shaped workbench. It is not a mock-up. The `CLAUDE.md` hard rules still apply: no connection to live Daisy, Meta WhatsApp, the ticketing system or real customer data, and the production Daisy codebases are not changed. The contracts below mirror the Daisy API shape, so the same signals can later be pointed at Daisy.

## 2. Feature Gap Analysis

Status key: **Available** (works today), **Incomplete** (exists, but not for every channel the brief names), **Enhance** (works, needs an addition), **Not Available** (new), **Integration** (needs a connection to another system).

Before this change every chat was WhatsApp: `chats` had no channel column and `views.ts` returned `channel: "whatsapp"` for all of them.

| Capability | Email | Live Chat | WhatsApp | Status Before | What Exists | Work in This Change |
| --- | --- | --- | --- | --- | --- | --- |
| Focus time tracking | Yes | Yes | Yes | Not Available | Nothing | Focus signals from the Workbench, focus sessions worked out by the API (section 3) |
| Focus session tracking | Yes | Yes | Yes | Not Available | Nothing | As above |
| Focus switching | Yes | Yes | Yes | Not Available | Nothing | Switches counted per agent and per hour |
| Focus without response | Yes | Yes | Yes | Not Available | Nothing | Each session marked responded or not, from the API's own send records |
| Effort to Resolution | Yes | Yes | Yes | Not Available | Message times, waiting switch, close reason | Effort breakdown per interaction (section 4) |
| Agent struggle detection | Yes | Yes | Yes | Not Available | Message Check blocks, moods, inquiries, waiting levels | Airis struggle assessment (section 5) |
| Concurrent chat management | No | Yes | Yes | Incomplete | Slots (3 for Chiew), queue, Kept Warm | Email does not take a chat slot; Live Chat uses the same slots |
| Send button cooldown | No | Yes | Yes | Enhance | Send pause, 30 s, per chat (`docs/send-pause.md`) | Off for Email; the pause line names the customer waiting longest |
| Pending party detection | Yes | Yes | Yes | Available | Waiting for Agent / Customer switch (`docs/waiting-switch.md`) | Internal dependency read from the switch (section 4) |
| Customer message burst detection | No | Yes | Yes | Not Available | Agent-side reply consolidation only | Burst rule and inbox note (section 6) |
| Contextual response validation | Yes | Yes | Yes | Available | Message Check, No Next Step, Articulator | Works on every channel because it runs on the text |
| Message consolidation guidance | No | Yes | Yes | Incomplete | Reply hold and merge (`docs/reply-consolidation.md`), WhatsApp only | Live Chat too; never Email |
| Messaging cost optimization | No | No | Yes | Available | WhatsApp Cost tab | Stays WhatsApp only |
| Real-time quality guardrails | Yes | Yes | Yes | Available | Message Check, abuse policy, identity protection | No change |
| Customer sentiment intelligence | Yes | Yes | Yes | Available | Nine moods, emotion per chat | Mood feeds the struggle assessment |
| Proactive Gold Case guidance | Yes | Yes | Yes | Available | Agent Brief, Gold Cases | The help nudge points to the Agent Brief |
| Resolution playbooks | Yes | Yes | Yes | Available | Playbooks in the Airis column | No change |
| Email and Live Chat as channels | Yes | Yes | n/a | Not Available | Only the WhatsApp webhook | `chats.channel`, Live Chat webhook, Email inbound, simulator (section 7) |
| Monitoring and reporting dashboard | Yes | Yes | Yes | Not Available | Quality and ROI (after the interaction) | Agent Monitoring screen and CSV report (section 8) |
| Live Daisy, Meta WhatsApp, ticketing | | | | Integration | Contracts mirror Daisy | Out of scope by `CLAUDE.md` until approved |

## 3. Focus Tracking

### Signals (Workbench to API)

The Workbench reports raw signals only. It never decides what a session is.

| Signal | When |
| --- | --- |
| `chat_selected` | The agent opens a chat (chatId set) |
| `chat_cleared` | No chat is open any more |
| `app_visible`, `app_hidden` | `document.visibilityState` changes, and `app_hidden` on page hide |
| `window_focus`, `window_blur` | The browser window gains or loses focus |
| `input` | Key, pointer or scroll activity in the Workbench, at most one every 5 s |
| `compose_start`, `compose_end` | The reply box gets its first character, or becomes empty |
| `heartbeat` | Every 20 s while the page is visible |

- Batches go to `POST /v1/activity/signals` every 5 s, and with `navigator.sendBeacon` on page hide.
- Only the fact that input happened is sent. Keystrokes, text and cursor positions are never sent or stored.
- The API stores each signal in `focus_signals` with the browser time (clamped: never in the future, never before the tab's previous signal, at most 10 minutes old) and the time received. One `activity.signals_recorded` audit row per batch.

### Focus sessions (worked out by the API)

A focus session is one continuous stretch where a chat is on screen, the app is visible and the window has focus. It ends when the agent switches chat (`switched`), clears the chat (`cleared`), hides the app (`app_hidden`), leaves the window (`window_blur`), the chat closes (`chat_closed`), or the tab goes silent for `staleAfterSec` (`stale`). An open session has `endReason: "open"`.

Inside each session:

- **Focus time (observed):** the session's length. It shows the chat was on screen, not that work happened.
- **Active handling (confirmed):** the union of `[input, input + activeWindowSec]`, compose spans, and API actions by that person on that chat (send, draft check, verify, articulate, inquiry, waiting switch), clipped to the session. Overlaps count once.
- **Inactive focus:** focus time minus active handling.
- **Compose time:** union of compose spans in the session.
- **Responded:** an agent message was delivered or held in that chat during the session.

Per agent and day: focus, active, inactive, compose, number of sessions, sessions without a response, switches (sessions that ended `switched`), switches per hour of focus, focus losses (sessions that ended `app_hidden` or `window_blur`), responses.

`deriveFocusSessions` is a pure function of the signals, the API actions and the chat close times, so the same signals always give the same sessions.

## 4. Effort to Resolution

Per interaction (chat or email), across everyone who touched it:

| Figure | Meaning |
| --- | --- |
| Effort to Resolution | Active handling by every person, de-duplicated within each person (two tabs count once), added across people (two people working at once is two people's effort) |
| Focus time | Observed focus, all people |
| Active handling | As above |
| Inactive focus | Focus minus active handling |
| Compose time | Time spent writing replies |
| Customer waiting | Assigned and waiting on the agent side (last-message rule or the Waiting for Agent switch) |
| Of which internal dependency | Waiting while the agent had set **Waiting for Agent** by hand: the agent is checking with another team |
| Waiting on customer | Waiting on the customer's reply |
| Queue time | From the first customer message to assignment |
| Escalation effort | Focus time on the chat by a Team Lead or QA Reviewer (for example looking in from Agent Monitoring) |
| Multi-agent effort | Focus time by agents other than the assigned agent |
| Total elapsed | From the first customer message to close, or to now |

Waits come from the messages and the `chat.waiting_set` audit rows, so nothing new is stored for them. Spans never overlap: at any moment the chat is in exactly one of queue, waiting on agent, waiting on customer, or ended.

## 5. Struggle Detection

Airis assesses each open interaction on the scheduler tick (and after each signal batch). Thresholds, labels and copy live in `packages/scenarios/data/agent-activity.yaml`.

| Signal | Kind | Default |
| --- | --- | --- |
| Returns without replying: sessions without a response since the customer's last message | time | 3 or more |
| Long inactive focus while the customer waits | time | 120 s or more |
| Long compose with nothing sent | time | 180 s or more |
| Repeated blocked drafts in this chat (Message Check or No Next Step) | quality | 2 or more |
| Customer waiting at the critical level | conversation | `waitLevel` critical |
| Negative mood (angry, frustrated, upset) | conversation | from the chat's emotion |
| Several inquiries, a reopened case, or a long conversation | conversation | 2 inquiries, reopen, or 12 customer messages |
| Internal dependency waiting | conversation | 5 minutes or more |
| Juggling: many switches in the last 10 minutes, or every slot busy with customers waiting | workload | 8 switches |

Rules:

- **Prolonged focus alone is never a struggle, and neither is a hard conversation alone.** The level is `watch` only when at least two signals agree, at least one is a behaviour signal (time, quality or workload) and at least one is not a time signal. It is `help` with three or more such signals, or two plus a critical customer wait.
- **Likely cause**, as a hypothesis for the Team Lead, never a verdict: `complexity` (several inquiries, reopened case, long conversation), `process_friction` (internal dependency, verification still open, held replies), `workload` (juggling), else `competency_gap` only when there are quality signals (blocked drafts, long compose) on a case without complexity signals.
- The agent sees a supportive nudge in the Airis column ("Airis can help: open the Agent Brief for similar cases, or ask your Team Lead"). The Team Lead sees the signals with their evidence, the likely cause, and the caveat.
- Each level change writes audit `airis.struggle_changed` with the signals and rule version, and publishes `airis.struggle_changed`.
- An administrator can turn tracking and the agent nudges off (`GET` and `PUT /v1/settings/activity`, audited). With tracking off the Workbench sends nothing and the API drops any signals.

## 6. Channel Rules and Burst Detection

| Rule | Email | Live Chat | WhatsApp |
| --- | --- | --- | --- |
| Takes a chat slot | No | Yes | Yes |
| Send pause | No | Yes | Yes |
| Reply hold and merge | No | Yes | Yes |
| Burst detection | No | Yes | Yes |
| Messaging cost | No | No | Yes |
| Reminders and auto-close | No | Yes | Yes |

The rules live in one API function, `channelRules(channel)`; nothing else checks a channel name.

**Customer burst:** three or more customer messages within 30 s, with no company message after the first of them. `ChatSummary.burst` holds it until the agent or Airis replies. The inbox row shows "4 messages in 20 s" and the conversation shows "The customer sent 4 messages in 20 seconds. Read them all, then answer in one reply."

**Send pause:** `ChatDetail.sendPauseNext` names the assigned chat that has waited longest on the agent (customer name masked, waiting since), so the pause line reads "Message sent. Mei Ling has waited 1:20. Send unlocks in 0:24, or as soon as the customer replies."

## 7. Channels

- `chats.channel` (`whatsapp`, `live_chat`, `email`, default `whatsapp`) is set when the chat is created and returned in `ChatSummary.channel`.
- `POST /v1/channels/live-chat/webhook` (`LiveChatWebhook`) and `POST /v1/channels/email/inbound` (`EmailInbound`) create or continue a chat on their channel, matched by phone (Live Chat pre-chat form) or email address. Both write audit as the WhatsApp webhook does.
- Scenarios gain `channel` (default `whatsapp`). Priya's chat arrives on Live Chat. A new fictional email scenario arrives on demand from the presenter control **Customer Sends an Email (Demo)**, so the scripted runs are unchanged.
- The inbox shows a small channel label on every row (WhatsApp, Live Chat, Email).

## 8. Agent Monitoring Screen

`/monitoring`, nav pill **Agent Monitoring**. Team Leads (`monitoring.view_team`) see the team; an agent sees only their own figures ("Your Activity"). Live mode shows Live chats only, as every other screen.

1. KPI row: Agents Online, Open Interactions (by channel), Focus Time, Active Handling, Inactive Focus, Sessions Without Response, Switches per Hour, Chats Needing Help, Longest Customer Wait.
2. Agents: status, app state (focused, visible but unfocused, hidden, not seen), chat on screen now and for how long, slots, today's figures, help flags.
3. Interactions: customer (masked), channel, agent, pending party, elapsed, Effort to Resolution with its breakdown as a stacked bar, sessions (without response), cooldown left, struggle level with its signals.
4. Interaction detail: the focus timeline (sessions coloured by responded or not, waits underneath), the effort breakdown and the struggle evidence. A Team Lead can **Look In**: the transcript opens read-only and their focus counts as escalation effort.
5. Effort by Channel: average effort, focus, elapsed and customer wait per channel.
6. Recent Activity: "Chiew switched from Nadia to Mei Ling", "Chiew's app was hidden for 2:10", from the derived sessions.
7. **Download Report (CSV)** (`GET /v1/monitoring/report.csv`, audited `monitoring.report_downloaded`).

The caveat is always on screen: "Focus is what was on screen. Active handling is what was done. Airis flags a chat only when two or more signals agree, and never on focus time alone."

The screen refetches on `activity.updated`, `airis.struggle_changed` and the chat events, and ticks timers locally from API timestamps.

## 9. Contracts, Tables and Routes

- Contracts: `packages/contracts/src/activity.ts`, re-exported from the package index.
- Tables: `focus_signals` (new), `chats.channel` (new column). Run `pnpm db:reset` after pulling.
- Routes: `POST /v1/activity/signals`, `GET /v1/monitoring/overview`, `GET /v1/monitoring/chats/{id}`, `GET /v1/monitoring/report.csv`, `GET` and `PUT /v1/settings/activity`, `POST /v1/channels/live-chat/webhook`, `POST /v1/channels/email/inbound`, `POST /v1/simulator/email` (presenter control).
- Events: `activity.updated { personId }`, `airis.struggle_changed { chatId, agentId, level, likelyCause }`.
- Audit: `activity.signals_recorded`, `airis.struggle_changed`, `monitoring.report_downloaded`, `settings.updated` (activity), `webhook.message_received` with the channel as actor.

## 10. Governance

- Focus is labelled observed; active handling is labelled confirmed. Neither is a performance score.
- No content is captured: no keystrokes, no draft text, no screen capture.
- Agents can see their own figures. Team views need `monitoring.view_team`.
- Every struggle level change is audited with its signals, thresholds and rule version, so a Team Lead can explain it.
- Tracking can be switched off by an administrator, and the Workbench then sends nothing.

## 11. Done Means

- `pnpm typecheck` and `pnpm test` pass; new behaviour has unit tests (focus derivation, effort, struggle rules, channel rules, burst, routes and audit); a new e2e spec covers focus, the Monitoring screen and the Email and Live Chat rows; existing e2e specs still pass.
- `README.md` gets a short section.
