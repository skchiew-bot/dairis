# 06 · Airis Enhancements

Airis is the intelligence role: it reads every chat, judges every reply before it leaves, derives the agent's activity and offers help.
All of it runs in the API (`apps/api/src`), never in the browser. Thresholds, phrases and wording live in
`packages/scenarios/data/*.yaml`, so they can be tuned without code changes. Every decision is written to `audit_events` with its
correlation id.

## 1. Behavioural Intelligence (5.1, 5.2)

| Enhancement | How it works | Where |
| --- | --- | --- |
| Focus sessions | Raw signals from the Workbench (which chat is in view, input happened, visibility) become sessions with a start, an end and an end reason. The browser sends only that input happened, never what was typed | `activity/derive.ts`, `routes/activity.ts` |
| Observed versus productive focus | Observed focus is time a chat was in view. Productive activity is only what the API itself recorded: typing, sends, checks, reveals, actions | `activity/derive.ts` |
| Switching, focus without response | Switches per agent per window; each session is marked responded or not from the API's own send records | `activity/derive.ts`, `activity/snapshot.ts` |
| Effort to Resolution | Every second of an interaction falls in exactly one span: queued, or waiting on the agent, an internal team, an external party or the customer, so nothing is counted twice. Focus sessions sit alongside, never added on top | `activity/effort.ts` |
| Prolonged focus is not poor performance | Focus alone never raises a struggle level; long focus is compared with comparable ended cases first, and even then it counts only beside other signals | `activity/struggle.ts` |

## 2. Pacing, Pending Party and Bursts (5.3, 5.4, 5.5)

| Enhancement | How it works | Where |
| --- | --- | --- |
| Send cooldown in the API | After a send on Live Chat or WhatsApp, a second send is refused with 409 `send_paused` until the pause ends (30 s default, per conversation) | `airis/engine.ts`, `chats/pacingSettings.ts` |
| Controlled exceptions | An override with a reason, if the administrator allows it (`chat.send_pause_override`). Essential content (an enabled payment, legal, link or document exception) bypasses the pause when Essential Messages Bypass the Cooldown is on (`chat.send_pause_exception`) | `airis/engine.ts` |
| Cooldown effectiveness | Whether the agent moved to another waiting customer during the pause, and whether attention spread across chats | `activity/pacing.ts` |
| Pending party detection | The agent's own words ("I have escalated this to our billing team") set the party to internal or external; the agent can always correct it | `chats/pendingParty.ts`, `pending-party.yaml` |
| Wait attribution | Wait spans per party feed Effort to Resolution and the inbox timers | `chats/waiting.ts`, `activity/effort.ts` |
| Burst detection | 3 or more customer messages within 30 s with no company reply between: one warning per burst, never a block | `chats/channels.ts`, `channels.yaml` |

## 3. Contextual Response Validation (5.6)

Every reply is checked on nine criteria before it leaves: relevance, completeness, accuracy, redundancy, professionalism, compliance,
unauthorized commitments, survey solicitation and contribution to resolution.

- **Two columns.** A rule column (pure, deterministic, works offline) and a model column (the configured provider; the Mock provider
  offline). A criterion a rule cannot decide and no model judged is shown as Not Assessed, never as a pass.
- **Governance.** Each criterion maps to Guidance, Warning, Hard Stop or Off (`GET/PUT /v1/settings/validation`, Team Lead only).
  Defaults: hard stop for professionalism, compliance, unauthorized commitments and survey solicitation; warning for relevance and
  accuracy; guidance for the rest. A warning needs the agent's Send Anyway (`chat.validation_acknowledged`); a hard stop never sends.
- **Decision log.** `chat.response_validated` records each criterion's outcome, source, reason and evidence, the rule version, the
  provider, the model and the prompt version.
- **Language.** A reply written in another language than the customer's (an Articulate version) is not word-compared for relevance or
  completeness; figures are still checked for accuracy.
- Code: `airis/validation.ts`, `airis/policyRules.ts`, `airis/facts.ts`, `validation.yaml`.

## 4. Message Optimization and WhatsApp Cost (5.7)

| Enhancement | How it works | Where |
| --- | --- | --- |
| Recommend, never collect | The default mode recommends before transmission and holds nothing. The older automatic hold is a switchable option | `replies/optimize.ts`, `replies/settings.ts` |
| Agent approval | A substantive rewrite is sent only after the agent chooses it (`chat.optimization_decided`) | `airis/engine.ts` |
| Preservation check | Facts, conditions and commitments in the original are listed; a recommendation that drops one is not offered | `replies/optimize.ts` |
| Three versions kept | Original, recommendation and final message, linked by an advice id | `reply_interventions` |
| Confirmed versus estimated | Confirmed avoidance (messages that were not sent) and estimated opportunity are separate figures | `replies/cost.ts` |
| Configurable rates | Free messages per number per month and the rate per message, from Settings | `replies/rates.ts` |

## 5. Struggle Detection and Proactive Help (5.8)

- **Signals** (`agent-activity.yaml`): returns without reply, long inactive focus, long compose, blocked drafts, critical wait,
  negative mood, complex case, internal dependency, juggling, excessive focus against comparable cases, unresolved questions, knowledge
  gap and rising frustration. Each carries evidence in plain words.
- **Levels:** none, watch and help, with a likely cause (Complex Case, Process Friction, Workload, Possible Skills Gap). A hard
  conversation alone is never a struggle. Full chat slots count as juggling only once every customer in them has waited 2 minutes.
- **Help:** when the level rises, Airis offers the closest current Gold Case, its playbook and the article (`airis.assist_offered`); the
  agent's I Used This or Dismiss is recorded (`airis.assist_feedback`). The Team Lead sees the same in Agent Monitoring.
- Code: `activity/struggle.ts`, `activity/snapshot.ts`, `activity/assist.ts`.

## 6. Gold Case Intelligence (5.9)

| Enhancement | How it works | Where |
| --- | --- | --- |
| Relevance score | 0 to 1 from scenario match (0.4), the customer's cue words (0.3), issue category (0.2) and channel (0.1), with reasons | `gold/relevance.ts`, `gold-cases.yaml` |
| Outdated protection | Each approved version has a review-by date; a case past it is never offered as current and shows Review Due | `gold/relevance.ts` |
| Reuse | Version control and the two-person approval were already in place and are unchanged | `gold/goldCases.ts`, `gold/review.ts` |

## 7. Governance (10)

| Enhancement | How it works | Where |
| --- | --- | --- |
| Correlation ids | One per request (or `sys-` for background work), on every audit row and AI usage row | `observability/correlation.ts` |
| AI decision log | Validation and assistance decisions with provider, model and prompt version | `airis/validation.ts`, `activity/assist.ts` |
| Prompt versions | A short hash of each system prompt, stored per AI call (`mock-` prefix for the Mock provider) | `ai/prompts.ts` |
| Latency and cost | Request latency per route; tokens, cost and latency per AI call | `observability/requests.ts`, `ai_usage` |
| RBAC | Five permissions, each refusal audited `access.denied` | `auth/permissions.ts` |
| Settings history | Every change with before and after | `audit/settings.ts`, `GET /v1/settings/history` |
