# 10 · Feature Readiness Matrix

An honest status of every capability in the brief. The brief's rule applies: a feature is **Complete** only when it runs through the
real API, has passing automated tests and leaves audit evidence. Anything less is marked as it is.

Status key:

- **Complete:** works through the API and the UI, tested (unit or API, and in the browser where it shows on screen), audited.
- **Complete (API):** works and is tested through the API; the browser tests do not drive it yet.
- **Partial:** works for part of what the brief asks; the gap is stated.
- **Not Done:** not built.
- **Not Connected:** needs an approved connection to a real system; deliberately not connected.

Channels: E = Email, L = Live Chat, W = WhatsApp. Test files are under `apps/api/src` (API and unit), `apps/web/src` (web unit) and
`tests/e2e` (browser) unless a path is given.

## 1. Behavioural Intelligence

| Capability | E | L | W | Status | Evidence | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Focus time | ✓ | ✓ | ✓ | Complete | `activity/derive.test.ts`, `agent-activity.test.ts`, `21-monitoring.spec.ts` | Observed focus (in view) kept apart from productive activity (recorded by the API). |
| Focus sessions | ✓ | ✓ | ✓ | Complete | `activity/derive.test.ts`, `21-monitoring.spec.ts` | Start, end and end reason. |
| Focus switching | ✓ | ✓ | ✓ | Complete | `activity/derive.test.ts`, `21-monitoring.spec.ts` | |
| Focus without response | ✓ | ✓ | ✓ | Complete (API) | `activity/derive.test.ts` | |
| Effort to Resolution | ✓ | ✓ | ✓ | Complete | `activity/effort.test.ts`, `20-demo-control.spec.ts`, `21-monitoring.spec.ts` | One span per second; no double counting. |
| Struggle detection | ✓ | ✓ | ✓ | Complete (API) | `activity/struggle.test.ts`, `agent-activity.test.ts` | Prolonged focus alone never raises a level. |
| Proactive help | ✓ | ✓ | ✓ | Complete (API) | `proactive-assist.test.ts` | I Used This and Dismiss audited. |
| Agent Monitoring dashboard | ✓ | ✓ | ✓ | Complete | `agent-activity.test.ts`, `apps/web/src/screens/monitoring/*.test.ts`, `21-monitoring.spec.ts` | Team view for a Team Lead, self view for an Agent; report download audited. |

## 2. Pacing, Pending Party, Bursts

| Capability | E | L | W | Status | Evidence | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Send cooldown, 30 s per conversation, enforced in the API | n/a | ✓ | ✓ | Complete | `send-pause.test.ts`, `15-send-pause.spec.ts` | Never on Email (no conversation turn-taking). |
| Remaining time shown, next customer named | n/a | ✓ | ✓ | Complete | `15-send-pause.spec.ts` | |
| Authorized configuration | | ✓ | ✓ | Complete | `pacing-settings.test.ts`, `governance.test.ts` | Team Lead only; before and after audited. |
| Controlled exceptions and essential bypass | n/a | ✓ | ✓ | Complete | `pacing-exceptions.test.ts`, `22-send-guards.spec.ts` | |
| Cooldown effectiveness | n/a | ✓ | ✓ | Complete (API) | `activity/pacing.test.ts` | |
| Pending party: agent, customer, internal, external | ✓ | ✓ | ✓ | Complete | `pending-party.test.ts`, `14-waiting-switch.spec.ts`, `22-send-guards.spec.ts` | Detection from the agent's words, correctable by hand. |
| Wait attribution | ✓ | ✓ | ✓ | Complete (API) | `activity/effort.test.ts` | |
| Burst detection | n/a | ✓ | ✓ | Complete | `channels.test.ts`, `pacing-exceptions.test.ts`, `22-send-guards.spec.ts` | Warns once per burst; never blocks. |

## 3. Validation and Optimization

| Capability | E | L | W | Status | Evidence | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Nine validation criteria | ✓ | ✓ | ✓ | Complete | `airis/validation.test.ts`, `response-validation.test.ts`, `06-workbench-option1.spec.ts`, `16-next-step-audit.spec.ts`, `22-send-guards.spec.ts` | Rule column works offline; criteria a rule cannot decide need a model and show Not Assessed with the Mock provider. |
| Guidance, warning, hard stop per governance | ✓ | ✓ | ✓ | Complete | `response-validation.test.ts`, `governance.test.ts` | |
| AI decision log | ✓ | ✓ | ✓ | Complete (API) | `response-validation.test.ts`, `governance.test.ts` | Provider, model, prompt version, rule version. |
| Optimization advice (recommend mode) | n/a | ✓ | ✓ | Complete (API) | `optimization.test.ts` | Nothing is held by default. |
| Agent approval of substantive rewrites | n/a | ✓ | ✓ | Complete (API) | `optimization.test.ts` | |
| Original, recommendation and final retained | n/a | ✓ | ✓ | Complete (API) | `optimization.test.ts` | WhatsApp writes `reply_interventions` rows. Live Chat has no such rows, so the `chat.optimization_advised` and `chat.optimization_decided` audit rows hold the texts (redacted like every audit payload). |
| Confirmed versus estimated WhatsApp savings | n/a | n/a | ✓ | Complete (API) | `optimization.test.ts`, `replies/cost.test.ts`, `apps/web/src/screens/quality/savingsView.test.ts` | Shown in Quality and ROI; not in Agent Monitoring. |
| Configurable WhatsApp rates | n/a | n/a | ✓ | Complete (API) | `optimization.test.ts` | |

## 4. Gold Cases and Playbooks

| Capability | Status | Evidence | Notes |
| --- | --- | --- | --- |
| Similar cases, articles, playbooks in the Agent Brief | Complete | `gold-brief.test.ts`, `07-gold-cases.spec.ts` | |
| Step-by-step guidance | Complete | `gold-playbooks.test.ts`, `07-gold-cases.spec.ts` | |
| Version control and approval governance | Complete | `gold-cases.test.ts`, `gold-people.test.ts`, `07-gold-cases.spec.ts` | Two-person rule. |
| Relevance score | Complete (API) | `gold-relevance.test.ts` | The channel part scores only when a case's source interaction has a channel; the seeded cases have none, so it adds nothing in the demo. |
| Protection against outdated resolutions | Complete (API) | `gold-relevance.test.ts` | A case past its review date is never offered as current, and a playbook whose cited cases are all out of date is not offered either. |

## 5. Demo, Platform and Governance

| Capability | Status | Evidence | Notes |
| --- | --- | --- | --- |
| Scenario sets A to D | Complete | `demo-control.test.ts`, `packages/scenarios/src/demoSets.test.ts`, `20-demo-control.spec.ts` | Each set run in the browser: every customer arrives once with the right channel; B and C fill 3 of 3 slots and keep the fourth warm. |
| Demo Control Center | Complete | `demo-control.test.ts`, `apps/web/src/screens/demo/demoView.test.ts`, `20-demo-control.spec.ts` | 401, 403 (no `demo.control`, or a Live session) and 400 tested on every route. |
| Correlation ids | Complete | `governance.test.ts`, `apps/simulator/src/correlation.test.ts`, `apps/web/src/api/client.test.ts` | |
| RBAC | Complete | `governance.test.ts`, `security.test.ts`, settings specs as Rina K. | Every settings change is 403 for an Agent and a QA Reviewer, audited `access.denied`. Every route needs a signed-in person except sign-in and the display settings; the chat simulator uses its own private key instead (`04-api-specification.md`, section 1). Chat actions are audited as the person who did them. |
| Settings history | Complete (API) | `governance.test.ts`, `apps/web/src/screens/settings/historyView.test.ts` | Settings History card on the Settings screen (last 20 changes, who, before and after). Any signed-in person can read it; only a Team Lead can change settings. |
| Latency and AI cost monitoring | Complete (API) | `governance.test.ts` | |
| Privacy: masked fields, fictional data | Complete | `airis/engine.test.ts`, `inquiries.test.ts`, `governance.test.ts`, `security.test.ts`, `packages/scenarios` validation | Reveal: signed-in person only, one field, 3 seconds, 403 before verification, audited with the person who saw it. The simulator's Live routes, which carry a fictional customer's full phone and name, answer only to the simulator's key. |
| Error recovery | Complete (API) | `failure-recovery.test.ts` | Model time-out, 500 or throw; duplicate webhooks; restart; event stream reconnect; plain 500s; a refused send changes nothing. |
| Security tests | Complete (API) | `security.test.ts` | Route sweep, the simulator's private key, settings 403, reveal rules, keys never leaked, Live Production 403, append-only tables, hostile input, two worlds. |
| Offline (Mock provider) | Complete | `05-offline.spec.ts` | Every browser spec blocks outside requests. |
| Live Daisy, Meta WhatsApp, ticketing | Not Connected | - | Forbidden until approved. |
| Social messaging | Not Done | - | Out of scope (Q1 2027). |
