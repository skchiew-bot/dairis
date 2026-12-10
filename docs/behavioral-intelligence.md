# Behavioural Intelligence, Wave 2: Pacing, Pending Party, Validation, Optimization, Assistance, Governance and the Demo Control Center

Sections 5.3 to 12 of the demo owner's brief ("Daisy and Airis: Real-Time Behavioral Intelligence and Functional Product Demo", 10 Dec 2026). Wave 1 (focus, Effort to Resolution, struggle, channels, Agent Monitoring) is in `docs/agent-activity.md`. Contracts: `packages/contracts/src/intelligence.ts` and the fields marked "docs/behavioral-intelligence.md" in `packages/contracts/src/index.ts` and `activity.ts`.

**Daisy and Airis roles (brief section 6).** Daisy is the interaction and behavioural event platform: channels, chats, assignment, pacing, pending party, focus signals, settings and audit. Airis is the intelligence and intervention engine: validation, optimization advice, struggle, assistance, Gold Cases and evaluations. In this repository both run in the one API process (`apps/api`), in separate modules; the web app only calls the API.

**No fabricated outcomes (brief section 6).** Every Airis judgement says where it came from: `source: "rule"` (a deterministic check in the API) or `"model"` (the configured provider). A criterion that neither a rule nor a configured model can assess is `not_assessed` and is never shown as a pass. The Mock provider is labelled as such wherever its answer is shown.

## 5.3 Intelligent Conversation Pacing

Existing: the per-chat send pause (`docs/send-pause.md`), 30 s default, enforced by the API (409 `send_paused`), ended early by the customer's reply. Wave 1 turned it off for Email and added `sendPauseNext`.

- **Configuration (authorised).** `GET` and `PUT /v1/settings/pacing` (`PacingSettings`). WhatsApp uses chat timing's `sendPauseSec`; Live Chat uses `liveChatPauseSec` or, when null, the same. Changing it needs `settings.manage` (section 10).
- **Controlled exceptions.**
  - Essential content bypasses the pause automatically when `essentialBypass` is on: a draft matching the reply-rule exceptions (payment, legal, link, document, from `replies/rules.ts`). Audited `chat.send_pause_exception { kind }`.
  - Otherwise, while paused, the 409 body lists `overrideReasons` (labels in YAML). The agent may resend with `pauseOverride { reason, note? }` when `overridesAllowed`. Audited `chat.send_pause_override { reason, note, pausedUntil }`. With overrides off, 409 as before.
  - Urgent and essential messages from Airis (warnings, closing, reminders) are never paused, as today.
- **Effectiveness.** `PacingFigures` per agent (`AgentActivity.pacing`) and overall (`MonitoringOverview.pacing`), from the messages and the focus sessions: pauses, redirected (another chat opened during the pause), servedOther (a reply delivered to another waiting customer during the pause), overrides, essential bypasses, redirect rate, and the longest other-customer wait at the start and end of each pause.

## 5.4 Pending Party Intelligence

Existing: Waiting for Agent / Customer switch (`docs/waiting-switch.md`). It gains two parties.

- `waitingOn` is `agent`, `customer`, `internal` (an internal investigation, another team) or `external` (a courier, bank, technician or partner). `waitingSource` says how it was decided: `rule` (last message), `agent` (set by hand) or `airis` (detected). `waitingNote` names who is being waited on.
- **Detection.** When an agent message is delivered and it matches a phrase list in `packages/scenarios/data/pending-party.yaml` (for example "check with our billing team" for internal, "the courier" or "the technician will" for external), Airis sets the switch to that party with `by: "airis"` and the matched note. Audited `chat.pending_party_detected { party, phrase }`. The agent can change it with the switch at any time.
- **Rules.** Internal and external waits send no reminders and never auto-close. They have a wait level counted with `dependencyAlertMin` instead of `agentWaitAlertMin`. The next customer or agent message ends them, as today.
- **Attribution.** `EffortBreakdown` splits the customer's waiting into `agentWaitSec`, `internalWaitSec` and `externalWaitSec` (their sum is `customerWaitSec`), and `WaitSpan.party` includes `external`. Waiting on the customer stays `waitingOnCustomerSec`.
- `POST /v1/chats/{id}/waiting` takes `{ waitingOn, note? }`.

## 5.5 Customer Message Burst Detection

Existing after wave 1: `ChatSummary.burst`. It gains `settlesAt`: the customer's last message plus `burstSettleSec` (default 8), null once passed.

- **Guard.** With `burstGuard: "warn"`, a send while `settlesAt` is in the future returns 409 `BurstSettlingError` once per burst (audited `chat.burst_guard_warned`). Resending with `ignoreBurst: true` sends at once (audited `chat.burst_guard_overridden`). After `settlesAt` there is no guard, so no reply is ever delayed by more than a few seconds and never without the agent's choice.
- Email has no burst rule (wave 1 channel rules).

## 5.6 Contextual Response Validation

Existing: Airis Message Check (`message_check`: unconfirmed promise, unprofessional language, sensitive data, with a rewrite), No Next Step, Articulator. Wave 2 turns this into nine criteria with configurable governance.

| Criterion | Rule check (always runs, no model) | Model check (real provider only) |
| --- | --- | --- |
| Relevance | Shares no topic words with the customer's latest messages or the case topic | Answers something the customer did not ask |
| Completeness | A customer question since the last agent reply is not addressed (question marks and question words, phrase overlap) | Same, judged |
| Accuracy | A price, amount, duration or date differs from the scenario facts (`facts:` in the scenario YAML) or the knowledge article | Contradicts the facts in the input |
| Redundancy | Near-repeat (word overlap 0.8 or more) of an earlier agent message in this chat | Same |
| Professionalism | Existing unprofessional language rule | Existing |
| Compliance | Existing sensitive data rule, plus the abuse and legal phrase lists | Existing |
| Unauthorized commitment | Existing unconfirmed promise rule | Existing |
| Survey solicitation | Phrase list: asks for a score, stars or a good rating (`validation.yaml`) | Same, judged |
| Resolution contribution | Greeting only, a waiting note only, or no answer or next step (reuse the No Next Step rule) | Same, judged |

- **Governance.** `GET` and `PUT /v1/settings/validation` (`ValidationGovernance`, defaults `VALIDATION_DEFAULTS`). The verdict is the strongest action among flagged criteria. `block`: not sent (as today's block, with the rewrite). `warn`: not sent until the agent resends with `acknowledgeWarnings` (audited `chat.validation_acknowledged`). `guide`: sent, and the guidance shows. `off`: the criterion is not shown.
- **Before sending.** `POST /v1/chats/{id}/messages/check` returns the same `validation`; sending runs it again on the server.
- **Decision log.** Each validation writes audit `chat.response_validated` with every criterion's outcome, source, action, the rule version, provider, model and prompt version. `validationId` is that audit id. The existing `check` field stays for older clients.
- With a real provider, `message_check` returns per-criterion flags for the model column; rules always run and a rule flag is never cleared by the model. With Mock, model-only parts are `not_assessed` unless a rule decides.

## 5.7 Intelligent Message Optimization

Existing: reply consolidation (`docs/reply-consolidation.md`) holds quick follow-ups and merges them automatically. The brief forbids a hidden collection bucket, so the default becomes **recommend** mode. `hold` mode stays for the existing tests (`REPLY_CONSOLIDATION_MODE=hold`).

- **Recommend mode.** Nothing is held. When a draft is greeting only, a waiting note only, a short fragment (no answer, 6 words or fewer), or a follow-up within 20 s of the agent's own unanswered message, the send returns `optimization: OptimizationAdvice` and no message. Choices:
  - **Keep Writing** (web only): the draft stays in the agent's own reply box. When the agent then sends one complete reply, the send carries `advice { choice: "combined" }`: a confirmed avoidance.
  - **Send Recommended** (`choice: "recommended"`): sends the recommendation. When `substantive` is true (it adds words beyond the agent's own, for example the suggested reply), this is the agent's approval and is recorded (`approved_by`, `approved_at`). A confirmed avoidance.
  - **Send as Written** (`choice: "original"`): sends the draft. An estimated opportunity.
- **Preservation.** `preserved` lists every figure, date, condition word ("if", "unless", "within") and commitment in the original and whether the recommendation keeps it. A recommendation that drops any is never offered; the advice is Keep Writing instead.
- **Retention.** `reply_interventions` keeps the original (`originals`), the recommendation, the final text and the outcome in rows linked by `advice_id` (the table is append-only).
- **Savings.** `SavingsSplit` separates confirmed avoidance from estimated opportunity everywhere it is shown (WhatsApp Cost tab, Agent Monitoring). WhatsApp only. Rates come from `GET` and `PUT /v1/settings/whatsapp-rates`, defaulting to the YAML values (RM 0.0564, 1,000 free per number per month).
- No AI rewrite is ever sent without the agent pressing a button (Use Rewrite, Use Suggested Reply, Articulate, Send Recommended); each keeps its original and final text.

## 5.8 Real-Time Agent Struggle Detection

Wave 1 signals stay. Added signals, in `agent-activity.yaml`:

| Signal | Kind | Rule |
| --- | --- | --- |
| Excessive focus for this case type | time | Focus on this chat over 1.5 times the median focus of ended chats of the same Gold Case category (3 or more), else over the category baseline in YAML; the evidence names which |
| Unresolved customer questions | conversation | 2 or more customer questions without an agent reply since, or one older than 3 minutes |
| Possible knowledge gap | quality | 2 or more validation flags for accuracy or completeness, or the agent rewrote with Articulate twice, in this chat |
| Rising frustration | conversation | The mood worsened by 2 or more steps over the last 3 readings (mood history kept in the chat state) |

- **Proactive assistance.** When the level rises to `help`, or to `watch` with a knowledge gap or unresolved questions, Airis offers help without being asked: `ChatDetail.assist` (`AssistOffer`) with the most relevant current Gold Case, the approved playbook and its steps, and the knowledge article. Audited `airis.assist_offered` once per rise. `POST /v1/chats/{id}/assist/feedback` records opened, used or dismissed (audited `airis.assist_feedback`). Agent Monitoring shows offers and how many were used.

## 5.9 Gold Case Intelligence

Existing: Gold Case library with two-person approval and versions, Playbooks, Agent Brief with classification, withdrawal suspends linked playbooks (`docs/gold-cases.md`). Added:

- **Relevance.** Every Gold Case the brief or an assist offer shows carries `GoldCaseRelevance`: a score (classification strength, matching cues, same category, same channel), the reasons, its version and `current`.
- **Outdated protection.** Each approved version has `reviewBy` (approval date plus `reviewAfterDays` from YAML, default 180). A case past it, withdrawn, or superseded is not `current` and is never recommended; the library shows it as Review Due.

## 7. Demonstration Scenarios

Each is a scenario set in `packages/scenarios/data/demo-sets.yaml`, started from the Demo Control Center. Every event comes from the API, the simulator posting to the real channel routes, and the presenter's own actions.

| Set | Channel | Customers | Shows |
| --- | --- | --- | --- |
| A · Email | Email | Mei Ling, Priya and the wave 1 email customer, all by email | Several assigned emails (no slots), focus switching, cumulative effort, an internal investigation (pending party), response events, Gold Case guidance |
| B · Live Chat | Live Chat | Nadia, Mei Ling, Jason concurrent; Priya queued | Three concurrent chats, independent cooldowns, focus switching, pending party, customer waiting time, Airis assistance |
| C · WhatsApp | WhatsApp | Nadia, Mei Ling, Jason; Priya queued (today's run) | Concurrency, customer bursts, response validation, optimization advice, WhatsApp savings |
| D · Complex Issue | WhatsApp | Mei Ling alone | Struggle detected from the presenter's real behaviour, an approved Gold Case retrieved, step-by-step guidance to resolution |

The simulator reads the running set (`demo.run_started`, `GET /v1/demo/run`) and posts each customer to its set's channel route. Scenario scripts may hold a `greetingByChannel` override so an email greeting reads like an email.

## 8. Demo Control Center

Screen `/demo`, nav pill **Demo Control Center**, Simulator only, needs `demo.control`.

- **Scenario sets:** the four sets with their steps and showcases; **Start Set** (`POST /v1/demo/run`) resets the Simulator world and starts it; **Reset** (same route with the current set).
- **Customer view:** the selected chat as the customer sees it (customer-facing messages only), with a box to type as the customer (`POST /v1/demo/customer-message`, sent through the chat's own channel route).
- **Agent view:** the agent's current focus, timers and the chat's state (pending party and source, cooldown, burst, struggle, assist), with **Open Agent Workbench** in a new window. The two windows share the sign-in, so focus moves between them are recorded for real.
- **Behavioural and Airis event stream:** `GET /v1/demo/events` (audit rows and AI calls as one stream, with correlation ids and latency), filterable by category.
- **Gold Case recommendations:** the selected chat's Agent Brief and assist offer.
- **API execution status:** `GET /v1/observability/api` (per-route count, errors, p50 and p95) and the last calls; each row links to its trace (`GET /v1/observability/trace/{correlationId}`).
- **Effort to Resolution:** the selected interaction's breakdown and timeline (wave 1 routes).
- **Reset** keeps the audit history: append-only tables are never cleared by the reset; it rebuilds the Simulator world's chats, customers' today state and the simulator, and writes `demo.reset` with what it cleared. Live chats are untouched.

### Demo Control Center as built

The screen is `apps/web/src/screens/demo/`, the routes `apps/api/src/routes/demo.ts` with `apps/api/src/demo/`, and the sets `packages/scenarios/data/demo-sets.yaml` (loaded and checked by `packages/scenarios/src/demoSets.ts`). It differs from the list above in these ways:

- **Who may use it.** Every `/v1/demo/*` route answers 401 without a session, 403 to a Live session ("The Demo Control Center works in Simulator mode only."), 403 without `demo.control`, then 400 for invalid input. The permission is checked inline until the shared `requirePermission` helper is merged (marked `RBAC: use requirePermission after merge`). The nav pill shows only for Simulator sessions that carry `demo.control`.
- **Reset is the start of a run.** Start Set and Reset are the same call, `POST /v1/demo/run { setId }`; Reset sends the running set again. The reset runs in one transaction:
  - It removes every Simulator (telco) chat with its messages, inquiries, interventions and incidents, and the Simulator focus signals.
  - It puts tickets, contacts, surveys, evaluations, reviews and review follow-ups back to the seeded rows (`simulatorStartRows()` in `packages/db`, the same seed `pnpm db:reset` runs, without the WhatsApp history). Rows of Live customers (`cus-live-…`) are not touched.
  - It sets every agent's Simulator status to Offline, audited `agent.status_changed { reason: "demo_reset" }`, so the arrivals start when the presenter goes Available, as after `pnpm db:reset`. Live status is untouched.
  - It keeps customers, settings, Gold Cases, Playbooks and every Live row. It never deletes from the append-only tables (`audit_events`, `ai_usage`, `wa_service_messages`, `reply_interventions`).
  - It is audited `demo.reset { cleared, restored, agentsOffline, resetSec, run }` and `demo.run_started { setId, run, startedAt }`, and publishes `demo.run_started` after the commit.
- **Fresh chat ids per run.** Because the append-only rows stay, a run reusing C-1002 would inherit the earlier run's audit trail, AI calls and WhatsApp Cost rows. Run 0 (no set since `pnpm db:reset`) keeps the scripted ids; run n gives C-1002 the id C-(1002 + 100 n), so C-1102, then C-1202. `GET /v1/demo/run` lists every Simulator scenario's chat id and channel for the run. For the same reason the next API evaluation id never goes below the highest one an earlier run used (`evaluationFloor`), and the Articulator AI "today" counts start at the run.
- **What stays from earlier runs.** WhatsApp Cost rows and AI spend of earlier runs stay in their totals (they are append-only). The run itself is stored in the settings table (`demo.run`), so `pnpm db:reset` clears it.
- **Email has no Pulse Check.** A set may send a WhatsApp scenario by email (Scenario A). The engine skips a scenario's Pulse Check step on a channel without one (audited `airis.step_run { skipped: "no_pulse_check" }`), and the simulator leaves out the customer's "Yes, still here." line, using `pulseCheck` from `GET /v1/demo/run` so the channel rule stays in the API.
- **Simulator.** On `demo.run_started`, and when it connects, the simulator reads `GET /v1/demo/run` with its own Simulator session, forgets the earlier run's chats and plays the set's customers in order on the set's channels. Email customers need no slot. The on-demand email still answers **Customer Sends an Email (Demo)**. With no set started it behaves exactly as before.
- **Customer view.** `GET /v1/demo/chats/{id}` (added) gives the customer-facing messages and the chat's state, computed by the same functions as the Workbench and Agent Monitoring. An identity-check answer shows as its label, never its value.
- **Event stream.** `GET /v1/demo/events?after=&limit=` reads the audit rows and AI calls since the run started (else since local midnight), skipping `ai.call` and `ai.cache_hit` rows, which repeat the AI calls. Live rows never appear. Each event gets a category and a sentence-case summary from `demo-sets.yaml`. A summary is filled only from listed payload fields holding short codes or counts, so no typed text or masked value can reach it; anything else falls back to the action's name. Correlation ids and latency come from `audit_events.correlation_id`, `ai_usage.correlation_id` and `ai_usage.latency_ms` (else the matching `ai.call` row). They are empty until the governance work writes them. With a cursor, a page holds the oldest newer events, so a poll that falls behind catches up.
- **Polling.** The screen polls every 1.5 s and refetches at once on any server event. API Execution Status and a correlation id's trace show "Not available yet" while `GET /v1/observability/api` and `/trace/{id}` answer 404.

## 10. Governance and Observability

| Requirement | Implementation |
| --- | --- |
| Correlation ids | `x-correlation-id` on every request (the caller's when valid, else a new one) and response; carried with AsyncLocalStorage into every `audit_events.correlation_id` and `ai_usage.correlation_id`; the web client and the simulator send one per action; `GET /v1/observability/trace/{id}` |
| Behavioural event audit trails | `focus_signals` (raw), `activity.signals_recorded`, and every action above audited |
| AI decision logging | `ai.call` audit rows and `chat.response_validated` with criteria, sources and versions |
| Prompt and model versions | `promptVersion` per task (the first 10 hex characters of the SHA-256 of the prompt text) in `ai_usage.prompt_version` and the audit payload; model in both, as today |
| Human approval records | Evaluation approvals (existing), substantive optimization approvals, pause overrides, validation acknowledgements, assist feedback |
| Role-based access | `settings.manage` for every settings `PUT` (403 otherwise; Team Lead has it), `monitoring.view_team`, `demo.control`, the Gold Case permissions |
| Configuration management | Every settings change audited `settings.updated { area, before, after }`; `GET /v1/settings/history` |
| Data privacy | Masked fields only through reveal; no typed text in focus signals; customer names masked in monitoring and exports; tracking switch |
| Error handling and recovery | Model failure falls back to rules with `source: "rule"` and a visible note; the web signal queue retries with back-off and caps its size; SSE reconnects; the simulator retries a refused post |
| API latency monitoring | Fastify `onResponse` hook into an in-memory 15-minute window; `ai_usage.latency_ms`; `GET /v1/observability/api` |
| AI token and cost tracking | `ai_usage` (existing), shown per task with latency |

## 11. Testing

Unit, API (route tests with `app.inject`), integration (API with the simulator), end-to-end (Playwright, one spec per scenario set A to D plus the Demo Control Center), security (authorisation matrix for every new route, input validation, no masked value or typed text in signals, monitoring, exports or traces), behavioural event accuracy (known signal timelines give exact sessions and effort), AI response validation (model output parsed by the task schema; invalid output falls back), failure and recovery (provider timeout, simulator down, API restart mid-session). Results and screenshots go to `docs/delivery/evidence/`.

## 12. Deliverables

All in `docs/delivery/`: capability inventory, gap analysis, solution architecture, API specification, Daisy enhancements, Airis enhancements, database and event schema, test results and acceptance evidence, feature readiness matrix, deployment and rollback, demonstration operating guide.
