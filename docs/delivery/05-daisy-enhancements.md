# 05 · Daisy Enhancements

Daisy is the interaction platform role in this demo: the agent's Workbench (inbox, conversation, composer), the channels, the
management screens and Settings. Everything listed here is in `apps/web` (screens) or the channel and chat parts of `apps/api`, built on
the baseline described in `01-capability-inventory.md`. The web app holds no business logic: each screen shows what an API route returns.

Live Daisy is not touched. These enhancements are made in this demonstration repository only (see `03-solution-architecture.md`,
section 1, for why and for the path to production).

## 1. Channels

| Enhancement | Before | Now | Where |
| --- | --- | --- | --- |
| Live Chat channel | Every chat was WhatsApp | Live Chat widget messages arrive through `POST /v1/channels/live-chat/webhook`; the chat shows a Live Chat pill | `apps/api/src/routes/webhook.ts`, `apps/api/src/chats/receive.ts` |
| Email channel | None | Inbound email through `POST /v1/channels/email/inbound`, matched to the customer by sender address; the Send pause and burst guard never apply to Email | same, plus `apps/api/src/chats/channels.ts` |
| One receive path | Per channel | Every channel hands its message to one receive function, so duplicates, assignment, the Airis call and the audit are identical | `apps/api/src/chats/receive.ts` |
| Channel rules | WhatsApp only | `packages/scenarios/data/channels.yaml` says which behaviours apply per channel (cooldown, burst, cost) | `apps/api/src/chats/channels.ts` |

## 2. Workbench

| Enhancement | What the agent sees | Where |
| --- | --- | --- |
| Pending party | The Waiting control beside Send has four parties: agent, customer, internal team, external party. The inbox row and the timer follow the party | `WaitingSwitch.tsx`, `pendingView.ts` |
| Send cooldown line | After a send on Live Chat or WhatsApp, Send shows the seconds left and the line names the customer who has waited longest | `ComposerGuards.tsx`, `sendFlow.ts` |
| Controlled exception | Send During Cooldown with a required reason, when the administrator allows it | `ComposerGuards.tsx` |
| Burst guard | While the customer is still sending, one warning per burst; Send Anyway always works | `ComposerGuards.tsx` |
| Validation card | Airis Warns Before Sending, or Message Blocked, with each criterion, its action, reason, evidence and whether a rule or a model found it. Not Assessed criteria are listed, never counted as a pass | `Conversation.tsx`, `sendFlow.ts` |
| Optimization advice | Before transmission, a recommendation to combine or tidy replies; the agent keeps theirs, uses the recommendation or edits it | `ComposerGuards.tsx` |
| Airis Can Help | When the struggle level rises, an offer with the closest Gold Case, playbook and article; I Used This or Dismiss | `AssistCard.tsx`, `assistView.ts` |
| Focus signals | The Workbench reports which chat is in view, typing and visibility; nothing is scored in the browser | `apps/web/src/activity/collector.ts` |

## 3. Management Screens

| Screen | What it shows | Where |
| --- | --- | --- |
| Agent Monitoring | Per agent: focus time, sessions, switches, focus without response, struggle level, Effort to Resolution split by party, cooldown effectiveness, help offers. A timeline and a drawer per interaction. CSV report | `apps/web/src/screens/monitoring/*` |
| Quality and ROI | WhatsApp cost with confirmed avoidance and estimated opportunity kept apart; advice savings | `WhatsAppCost.tsx`, `AdviceSavings.tsx` |
| Gold Cases Library | Relevance score, Review Due and past-review cases marked | `Library.tsx`, `goldView.ts` |
| Demo Control Center | Customer and agent views side by side, the event stream, timers, state, Airis events, Gold Case, API status, effort, Reset | `apps/web/src/screens/demo/*` |

## 4. Settings

All Settings changes need the `settings.manage` permission (Team Lead) and are audited with the value before and after. Other people see
Settings read only, with a note that says so.

| Card | Settings |
| --- | --- |
| Agent Activity | Track Agent Focus; Airis Help Nudges for Agents; thresholds |
| Chat Timing | Pause Send After a Reply and its seconds; Reminders; alert times; Demo Speed |
| Conversation Pacing | Live Chat Same as WhatsApp (or its own pause); Allow Urgent Override; Essential Messages Bypass the Cooldown; Burst Guard |
| Response Validation | Guidance, Warning, Hard Stop or Off for each of the nine criteria |
| Message Optimization | Recommend (default, nothing held) or Hold |
| WhatsApp Rates | Free Messages per Number per Month; Rate per Message (RM) |

## 5. Header and Layout

- The Demo Control Center tab shows only for people with `demo.control`.
- At 1366 x 768 the header stays on one row, and the reply box and Send stay on screen even with the Customer Details open and a
  Message Blocked strip showing (the details panel scrolls inside itself).
