# 04 · API Specification

The Airis API (`apps/api`, Fastify, port 4000) is the only thing the web app talks to. Every request and response body is a zod schema in
`packages/contracts`, parsed on the way in and on the way out. The full route table at the end of this file is generated from the code by
`node scripts/api-routes.mjs`, so it cannot drift: run it again after adding a route.

## 1. Conventions

| Topic | Rule |
| --- | --- |
| Base URL | `http://localhost:4000` (local demo). Every business route is under `/v1`. `/health` is the only unversioned route. |
| Sign-in | `POST /v1/auth/demo` (Simulator, a fictional demo person) or `POST /v1/auth/live` (Live, returns 403 while `LIVE_PRODUCTION_ENABLED=false`). Both return a `Session` with a token. |
| Auth | `Authorization: Bearer <token>`. The event stream also accepts `?token=` because `EventSource` cannot set headers. Every `/v1` route needs a session except seven public ones (`GET /v1/meta`, `GET /v1/settings`, and the five sign-in routes under `/v1/auth`); without one it answers 401 `Sign in first`. The list is `ROUTE_ACCESS` in `apps/api/src/auth/access.ts`, checked by one hook before any route runs. |
| Simulator key | The chat simulator is not a person, so it sends a private key in the `x-simulator-key` header instead of a session. Seven routes take only the key (the three channel webhooks and `POST /v1/simulator/customer-turn`, `survey-reply`, `live/next`, `live/chase`); a person's session gets 401 `Only the chat simulator may call this route`. Eleven routes take either (the event stream, chat reads, the demo run's state and the simulator's demo controls). The key is compared in constant time and never appears in a response, log or audit row. With no `SIMULATOR_KEY` in `.env`, the API creates `data/simulator.key` (mode 600) beside the database on first start and the simulator reads the same file, so nothing needs setting up. The web app never has it. |
| Permissions | `requirePermission(ctx, req, permission)` in `apps/api/src/auth/permissions.ts`. Five permissions: `settings.manage`, `monitoring.view_team`, `demo.control`, `gold_case.submit`, `gold_case.review`. A refusal is 403 with a plain message (for example `Only a Team Lead can change settings`) and writes `access.denied`. |
| Settings safety net | `guardSettingsRoutes` requires `settings.manage` for every PUT, POST, PATCH and DELETE under `/v1/settings`, including routes added later. |
| Errors | `{ "error": "<plain sentence>" }` (`ApiError`). 400 for a body that fails its contract, 401 no session, 403 not allowed, 404 not found, 409 state conflict (for example Send during the pause, or a chat that has ended), 429 after 5 failed Live sign-ins in 10 minutes. |
| Correlation ids | Every request carries one: the caller's `x-correlation-id` when valid, else a new `cor-<uuid>`. It is echoed on the response, written on every audit row and AI usage row the request causes, and readable at `GET /v1/observability/trace/:correlationId`. Background work (scheduler, Simulator) runs under its own `sys-` id. |
| Audit | Every route that changes data or reveals a field writes `audit_events` (append-only, enforced by triggers). Settings changes write `settings.updated` with `area`, `before` and `after`. |
| Masked fields | Leave the API only through `POST /v1/chats/:id/reveal`: one field at a time, shown for 3 seconds, 403 before identity verification (audited `chat.reveal_denied`), audited `chat.field_revealed`. |
| Worlds | `telco` (Simulator, Kirana) and `ewallet` (Live, Sutera Pay). A session sees only its own world's chats and events. |
| Events | `GET /v1/events` is a Server-Sent Events stream of the `Event` union (`packages/contracts/src/index.ts`), filtered to the session's agent and world. With the simulator's key and no session it serves the Simulator world, or both worlds with `?world=all`; nobody else can ask for both. See `08-database-and-event-schema.md`. |
| Model keys | Read from `.env` by the API process only. No route returns them; `GET /v1/meta` says only whether a key is present. |

## 2. Capability to Route Map

The brief's capabilities and the routes that implement them. Status of each is in `10-readiness-matrix.md`.

| Capability (brief section) | Main routes | Notes |
| --- | --- | --- |
| Focus time, sessions, switching, focus without response (5.1) | `POST /v1/activity/signals`, `GET/PUT /v1/settings/activity`, `GET /v1/monitoring/overview`, `GET /v1/monitoring/chats/:id` | The web sends raw focus signals only; the API derives sessions, switches and observed versus productive focus. |
| Effort to Resolution (5.2) | `GET /v1/monitoring/chats/:id`, `GET /v1/monitoring/report.csv` | Each second is counted once, in one bucket. Prolonged focus is never scored as poor performance. |
| Send cooldown and controlled exceptions (5.3) | `POST /v1/chats/:id/messages` (409 during the pause), `GET/PUT /v1/settings/pacing`, `GET/PUT /v1/settings/chat-timing` | Enforced in the API. Urgent and essential messages skip the pause; an exception records its reason. |
| Pending party and wait attribution (5.4) | `POST /v1/chats/:id/waiting`, event `chat.waiting_changed` | Agent, customer, internal or external, with the wait split by party. |
| Burst detection and consolidation (5.5, 5.7) | `POST /v1/chats/:id/messages/advise`, `POST /v1/chats/:id/hold/send`, `POST /v1/chats/:id/hold/cancel`, `GET/PUT /v1/settings/reply-consolidation` | Default mode `recommend`: Airis advises before sending and nothing is held. |
| Contextual validation and quality guardrails (5.6) | `POST /v1/chats/:id/messages/check`, `POST /v1/chats/:id/messages`, `GET/PUT /v1/settings/validation`, `GET /v1/chats/:id/audit` | Nine criteria; each is guidance, a warning or a hard stop per the governance setting. Decision logged as `chat.response_validated`. |
| WhatsApp cost optimization (5.7) | `GET /v1/whatsapp-cost/*`, `GET/PUT /v1/settings/whatsapp-rates` | Confirmed avoidance and estimated opportunity are separate figures. |
| Struggle detection and proactive help (5.8) | `GET /v1/chats/:id/airis`, `POST /v1/chats/:id/assist/feedback` | Evidence-based levels; the agent can use or dismiss an offer, both audited. |
| Gold Cases (5.9) | `/v1/gold-cases*`, `GET /v1/chats/:id/gold-cases/:goldCaseId` | Version control, approval, review-by dates; a case past review is never offered as current. |
| Playbooks | `/v1/playbooks*`, `GET /v1/chats/:id/playbooks/:playbookId`, `POST /v1/chats/:id/playbook/confirm` | Drafted from approved Gold Cases, approved by a Team Lead. |
| Sentiment | `GET /v1/chats/:id` (mood), events `airis.updated` | Mood per customer message, shown in the inbox and the chat header. |
| Channels (Email, Live Chat, WhatsApp) | `POST /v1/channels/whatsapp/webhook`, `POST /v1/channels/live-chat/webhook`, `POST /v1/channels/email/inbound` | Played by the local Simulator. Nothing connects to Meta, a chat vendor or a mail provider. |
| Demo Control Center (8) | `/v1/demo/*` | Needs `demo.control`. Starts a scenario set, posts customer messages through the real channel routes, streams events. |
| Governance (10) | `GET /v1/observability/api`, `GET /v1/observability/trace/:correlationId`, `GET /v1/settings/history`, `GET /v1/metrics/spend` | Latency per route, trace by correlation id, settings history, token and cost tracking. |

## 3. Key Request and Response Shapes

The contracts are the specification; these are the ones a reviewer usually asks for first.

- **Send a reply** `POST /v1/chats/:id/messages` body `SendMessage`: `text` plus optional decisions, each audited when used:
  `acknowledgeWarnings` (Send Anyway after a warning, `chat.validation_acknowledged`; never overrides a hard stop), `pauseOverride`
  `{ reason }` (send during the cooldown, `chat.send_pause_override`), `ignoreBurst` (send while the customer is still typing,
  `chat.burst_guard_overridden`), `advice` (the agent's choice on optimization advice), `useRewrite`, `articulated`.
  Response `SendMessageResponse`: `message` (null when nothing was sent), `validation` (`ResponseValidation`: verdict, per-criterion
  results with source `rule` or `model`, provider, model and prompt version), `optimization`, `nextStep`, `check`.
  Sending during the cooldown without an override is 409 with code `send_paused` and `pausedUntil`.
- **Check a draft** `POST /v1/chats/:id/messages/check` body `CheckDraft`, response `CheckDraftResponse`: the same validation without sending.
- **Reveal a field** `POST /v1/chats/:id/reveal` body `RevealField` `{ field: "name" | "nric" | "phone", inquiry? }`, response
  `RevealResponse` `{ field, value, ttlSeconds: 3, auditId }`. 403 before identity verification.
- **Pending party** `POST /v1/chats/:id/waiting` body `SetWaiting` `{ waitingOn: "agent" | "customer" | "internal" | "external", note? }`.
- **Settings** each area has `GET` and `PUT` on `/v1/settings/<area>`; `PUT` needs `settings.manage` and returns the stored value.

## 4. Route Table (Generated)

Run `node scripts/api-routes.mjs` to regenerate. The Permission column lists permission names a handler names itself; routes that check
through a shared helper (the Demo Control Center's `demoControl`, `guardSettingsRoutes`) are covered by section 1. The Access column is
`ROUTE_ACCESS` in `apps/api/src/auth/access.ts`: Session (a signed-in person), Simulator key, either, or Public.


| Method | Path | Access | Contracts | Permission | Audit Actions | File |
| --- | --- | --- | --- | --- | --- | --- |
| POST | `/v1/activity/signals` | Session | PostActivitySignals, PostActivitySignalsResponse | - | - | activity.ts |
| GET | `/v1/settings/activity` | Session | ActivitySettings | - | - | activity.ts |
| PUT | `/v1/settings/activity` | Session | ActivitySettingsUpdate, ActivitySettings | `settings.manage` | - | activity.ts |
| GET | `/v1/agents/:id` | Session | AgentView | - | - | agents.ts |
| POST | `/v1/agents/:id/status` | Session | SetAgentStatus, AgentStatusResponse | - | `agent.status_changed`, `chat.assigned` | agents.ts |
| POST | `/v1/auth/demo` | Public | DemoSignIn, Session | - | `auth.demo_denied`, `auth.demo_signed_in` | auth.ts |
| POST | `/v1/auth/live` | Public | LiveSignIn, Session | - | `auth.live_denied`, `auth.live_signed_in` | auth.ts |
| GET | `/v1/auth/session` | Public | SessionStatus | - | - | auth.ts |
| POST | `/v1/auth/sign-out` | Public | SignOutResponse | - | `auth.signed_out` | auth.ts |
| GET | `/v1/auth/demo-users` | Public | DemoUsers | - | - | auth.ts |
| GET | `/v1/chats` | Session or simulator key | ChatList | - | - | chats.ts |
| GET | `/v1/chats/:id` | Session or simulator key | ChatDetail | - | - | chats.ts |
| POST | `/v1/chats/:id/messages` | Session | SendMessage, SendMessageResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/messages/check` | Session | CheckDraft, CheckDraftResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/next-step/details` | Session | NextStepDetails | - | - | chats.ts |
| GET | `/v1/chats/:id/audit` | Session | ChatAuditTrail | - | - | chats.ts |
| POST | `/v1/chats/:id/articulator/articulate` | Session | ArticulateRequest, ArticulateResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/articulator/keep` | Session | ArticulatorKeep, ArticulatorKeepResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/waiting` | Session | SetWaiting, SetWaitingResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/assist/feedback` | Session | AssistFeedback, AssistFeedbackResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/messages/advise` | Session | CheckDraft, AdviseDraftResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/hold/send` | Session | HoldSendResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/hold/cancel` | Session | HoldCancelResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/actions` | Session | ChatAction, ChatActionResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/reveal` | Session | RevealFieldBody, RevealResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/accounts/search` | Session | AccountSearch, AccountSearchResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/inquiries` | Session | AddInquiry, ChatDetail | - | - | chats.ts |
| POST | `/v1/chats/:id/inquiries/active` | Session | SelectInquiry, AirisPanel | - | - | chats.ts |
| POST | `/v1/chats/:id/interventions` | Session | Intervention, ChatActionResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/case` | Session | OpenCase, OpenCaseResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/playbook/confirm` | Session | ConfirmPlaybookItem, ConfirmPlaybookResponse | - | - | chats.ts |
| GET | `/v1/chats/:id/playbooks/:playbookId` | Session | PlaybookRun | - | - | chats.ts |
| GET | `/v1/chats/:id/gold-cases/:goldCaseId` | Session | AssistGoldCase | - | - | chats.ts |
| GET | `/v1/knowledge/:id` | Session | KnowledgeArticle | - | - | chats.ts |
| POST | `/v1/chats/:id/close` | Session | CloseChat, CloseChatResponse | - | - | chats.ts |
| GET | `/v1/chats/:id/airis` | Session or simulator key | AirisPanel | - | - | chats.ts |
| GET | `/v1/customers/:id/journey` | Session | Journey, Date | - | - | chats.ts |
| GET | `/v1/demo/scenario-sets` | Session | DemoScenarioSets | - | - | demo.ts |
| GET | `/v1/demo/run` | Session or simulator key | DemoRunState | - | - | demo.ts |
| POST | `/v1/demo/run` | Session | DemoRun, DemoRunState | - | - | demo.ts |
| POST | `/v1/demo/customer-message` | Session | DemoCustomerMessage, DemoCustomerMessageResponse | - | `demo.customer_message` | demo.ts |
| GET | `/v1/demo/events` | Session | DemoEvents | - | - | demo.ts |
| GET | `/v1/demo/chats/:id` | Session | DemoChatView | - | - | demo.ts |
| POST | `/v1/evaluations` | Session | StartEvaluation, StartEvaluationResponse | - | - | evaluations.ts |
| GET | `/v1/evaluations` | Session | EvaluationListQuery, EvaluationList | - | - | evaluations.ts |
| GET | `/v1/evaluations/:id` | Session | EvaluationDetail | - | - | evaluations.ts |
| POST | `/v1/evaluations/:id/recommendation/approve` | Session | ApproveRecommendation, ApprovalConflict, ApproveRecommendationResponse | - | - | evaluations.ts |
| GET | `/v1/events` | Session or simulator key | - | - | - | events.ts |
| GET | `/v1/gold-cases/taxonomy` | Session | GoldTaxonomy | - | - | goldCases.ts |
| GET | `/v1/gold-cases/sources` | Session | GoldSourceQuery, GoldSourceList | - | - | goldCases.ts |
| GET | `/v1/gold-cases/prefill` | Session | GoldPrefillQuery, GoldPrefill | - | - | goldCases.ts |
| GET | `/v1/gold-cases/queue` | Session | GoldQueue | - | - | goldCases.ts |
| GET | `/v1/gold-cases` | Session | GoldCaseListQuery | - | - | goldCases.ts |
| GET | `/v1/gold-cases/:id` | Session | GoldCaseDetail | - | - | goldCases.ts |
| POST | `/v1/gold-cases` | Session | GoldCaseSubmission, GoldWriteResponse | - | - | goldCases.ts |
| POST | `/v1/gold-cases/:id/revisions` | Session | GoldCaseRevision, GoldWriteResponse, GoldCaseContent | - | - | goldCases.ts |
| POST | `/v1/gold-cases/:id/decision` | Session | ReviewDecision, GoldWriteResponse | - | - | goldCases.ts |
| POST | `/v1/gold-cases/:id/withdraw` | Session | Withdraw, GoldWriteResponse | - | - | goldCases.ts |
| GET | `/health` | Public | Health | - | - | health.ts |
| GET | `/v1/meta` | Public | Meta | - | - | health.ts |
| POST | `/v1/simulator/live/next` | Simulator key | LiveNextResponse | - | - | live.ts |
| POST | `/v1/simulator/live/chase` | Simulator key | - | - | - | live.ts |
| GET | `/v1/metrics/coverage` | Session | CoverageMetrics, MetricsQuery | - | - | metrics.ts |
| GET | `/v1/metrics/spend` | Session | SpendMetrics, SpendQuery | - | - | metrics.ts |
| GET | `/v1/metrics/routing` | Session | RoutingMetrics, MetricsQuery | - | - | metrics.ts |
| GET | `/v1/metrics/improvements` | Session | ImprovementsMetrics, MetricsQuery | - | - | metrics.ts |
| GET | `/v1/quality/articulator` | Session | ArticulatorQuality | - | - | metrics.ts |
| GET | `/v1/monitoring/overview` | Session | MonitoringOverview | - | - | monitoring.ts |
| GET | `/v1/monitoring/chats/:id` | Session | InteractionEffortDetail | - | - | monitoring.ts |
| GET | `/v1/monitoring/report.csv` | Session | - | - | `monitoring.report_downloaded` | monitoring.ts |
| GET | `/v1/observability/api` | Session | - | - | - | observability.ts |
| GET | `/v1/observability/trace/:correlationId` | Session | CorrelationId | - | - | observability.ts |
| GET | `/v1/settings/pacing` | Session | PacingSettings | - | - | pacing.ts |
| PUT | `/v1/settings/pacing` | Session | PacingSettingsUpdate, PacingSettings | `settings.manage` | - | pacing.ts |
| GET | `/v1/playbooks` | Session | PlaybookListQuery | - | - | playbooks.ts |
| GET | `/v1/playbooks/:id` | Session | PlaybookDetail | - | - | playbooks.ts |
| POST | `/v1/playbooks/draft` | Session | PlaybookDraftRequest, PlaybookDraftResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks` | Session | PlaybookSubmission, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/revisions` | Session | PlaybookSubmission, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/decision` | Session | ReviewDecision, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/withdraw` | Session | Withdraw, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/stp` | Session | StpFlag, GoldWriteResponse | - | - | playbooks.ts |
| GET | `/v1/reviews` | Session | ReviewListQuery, ReviewQueue | - | - | reviews.ts |
| POST | `/v1/reviews/:id` | Session | ReviewSubmission, ReviewResponse | - | - | reviews.ts |
| GET | `/v1/settings` | Public | - | - | - | settings.ts |
| PUT | `/v1/settings` | Session | DisplaySettingsUpdate | `settings.manage` | - | settings.ts |
| GET | `/v1/settings/chat-timing` | Session | ChatTimingSettings | - | - | settings.ts |
| PUT | `/v1/settings/chat-timing` | Session | ChatTimingSettingsUpdate, ChatTimingSettings | `settings.manage` | - | settings.ts |
| GET | `/v1/settings/reply-consolidation` | Session | ReplyConsolidationSettings | - | - | settings.ts |
| PUT | `/v1/settings/reply-consolidation` | Session | ReplyConsolidationSettingsUpdate, ReplyConsolidationSettings | `settings.manage` | - | settings.ts |
| GET | `/v1/settings/history` | Session | - | - | - | settings.ts |
| POST | `/v1/simulator/customer-turn` | Simulator key | CustomerTurnRequest, CustomerTurnResponse | - | `simulator.customer_turn` | simulator.ts |
| POST | `/v1/simulator/survey-reply` | Simulator key | SurveyReplyRequest | - | - | simulator.ts |
| POST | `/v1/simulator/chats/:id/quiet` | Session or simulator key | SimulatorQuiet, SimulatorQuietResponse | - | `simulator.customer_quiet`, `airis.updated` | simulator.ts |
| POST | `/v1/simulator/chats/:id/another-account` | Session or simulator key | SimulatorAnotherAccountResponse | - | `simulator.another_account` | simulator.ts |
| GET | `/v1/simulator/chats/:id/inquiry-turn` | Session or simulator key | SimulatorInquiryTurn | - | - | simulator.ts |
| GET | `/v1/simulator/chats/:id/articulator-turn` | Session or simulator key | SimulatorArticulatorTurn | - | - | simulator.ts |
| POST | `/v1/simulator/chats/:id/inquiries/:number/authorise` | Session or simulator key | SimulatorAuthoriseResponse | - | - | simulator.ts |
| POST | `/v1/simulator/email` | Session or simulator key | SimulatorEmailResponse | - | `simulator.email_requested` | simulator.ts |
| POST | `/v1/surveys` | Session | SendSurvey, SendSurveyResponse | - | - | surveys.ts |
| GET | `/v1/surveys` | Session | SurveyListQuery | - | - | surveys.ts |
| GET | `/v1/surveys/:id` | Session | SurveyDetailResponse | - | - | surveys.ts |
| POST | `/v1/surveys/mailbox/read` | Session | ReadMailbox, MailboxReadResponse | - | - | surveys.ts |
| GET | `/v1/settings/validation` | Session | ValidationGovernance | - | - | validationSettings.ts |
| PUT | `/v1/settings/validation` | Session | ValidationGovernance | `settings.manage` | `settings.updated` | validationSettings.ts |
| GET | `/v1/settings/whatsapp-rates` | Session | WhatsAppRateSettings | - | - | validationSettings.ts |
| PUT | `/v1/settings/whatsapp-rates` | Session | WhatsAppRateSettings | `settings.manage` | `settings.updated` | validationSettings.ts |
| POST | `/v1/channels/whatsapp/webhook` | Simulator key | WhatsAppWebhook | - | - | webhook.ts |
| POST | `/v1/channels/live-chat/webhook` | Simulator key | LiveChatWebhook | - | - | webhook.ts |
| POST | `/v1/channels/email/inbound` | Simulator key | EmailInbound | - | - | webhook.ts |
| GET | `/v1/whatsapp-cost/overview` | Session | WaOverview | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/roi` | Session | WaRoi | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/baseline` | Session | WaBaseline | - | - | whatsappCost.ts |
| PUT | `/v1/whatsapp-cost/baseline` | Session | - | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/reconciliation` | Session | WaReconciliation | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/interventions` | Session | WaInterventionQuery, WaInterventionList | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/llm-calls` | Session | WaLlmCallQuery, WaLlmCallList | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/service-messages` | Session | WaServiceMessageQuery, WaServiceMessageList | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/export/:file` | Session | WaExportKind | - | - | whatsappCost.ts |
