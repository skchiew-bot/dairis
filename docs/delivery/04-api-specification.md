# 04 · API Specification

The Airis API (`apps/api`, Fastify, port 4000) is the only thing the web app talks to. Every request and response body is a zod schema in
`packages/contracts`, parsed on the way in and on the way out. The full route table at the end of this file is generated from the code by
`node scripts/api-routes.mjs`, so it cannot drift: run it again after adding a route.

## 1. Conventions

| Topic | Rule |
| --- | --- |
| Base URL | `http://localhost:4000` (local demo). Every business route is under `/v1`. `/health` is the only unversioned route. |
| Sign-in | `POST /v1/auth/demo` (Simulator, a fictional demo person) or `POST /v1/auth/live` (Live, returns 403 while `LIVE_PRODUCTION_ENABLED=false`). Both return a `Session` with a token. |
| Auth | `Authorization: Bearer <token>`. The event stream also accepts `?token=` because `EventSource` cannot set headers. No token gives 401 `Sign in first`. |
| Permissions | `requirePermission(ctx, req, permission)` in `apps/api/src/auth/permissions.ts`. Five permissions: `settings.manage`, `monitoring.view_team`, `demo.control`, `gold_case.submit`, `gold_case.review`. A refusal is 403 with a plain message (for example `Only a Team Lead can change settings`) and writes `access.denied`. |
| Settings safety net | `guardSettingsRoutes` requires `settings.manage` for every PUT, POST, PATCH and DELETE under `/v1/settings`, including routes added later. |
| Errors | `{ "error": "<plain sentence>" }` (`ApiError`). 400 for a body that fails its contract, 401 no session, 403 not allowed, 404 not found, 409 state conflict (for example Send during the pause, or a chat that has ended), 429 after 5 failed Live sign-ins in 10 minutes. |
| Correlation ids | Every request carries one: the caller's `x-correlation-id` when valid, else a new `cor-<uuid>`. It is echoed on the response, written on every audit row and AI usage row the request causes, and readable at `GET /v1/observability/trace/:correlationId`. Background work (scheduler, Simulator) runs under its own `sys-` id. |
| Audit | Every route that changes data or reveals a field writes `audit_events` (append-only, enforced by triggers). Settings changes write `settings.updated` with `area`, `before` and `after`. |
| Masked fields | Leave the API only through `POST /v1/chats/:id/reveal`: one field at a time, shown for 3 seconds, 403 before identity verification (audited `chat.reveal_denied`), audited `chat.field_revealed`. |
| Worlds | `telco` (Simulator, Kirana) and `ewallet` (Live, Sutera Pay). A session sees only its own world's chats and events. |
| Events | `GET /v1/events` is a Server-Sent Events stream of the `Event` union (`packages/contracts/src/index.ts`), filtered to the session's agent and world. See `08-database-and-event-schema.md`. |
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
through a shared helper (the Demo Control Center's `demoControl`, `guardSettingsRoutes`) are covered by section 1.


| Method | Path | Contracts | Permission | Audit Actions | File |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/activity/signals` | PostActivitySignals, PostActivitySignalsResponse | - | - | activity.ts |
| GET | `/v1/settings/activity` | ActivitySettings | - | - | activity.ts |
| PUT | `/v1/settings/activity` | ActivitySettingsUpdate, ActivitySettings | `settings.manage` | - | activity.ts |
| GET | `/v1/agents/:id` | AgentView | - | - | agents.ts |
| POST | `/v1/agents/:id/status` | SetAgentStatus, AgentStatusResponse | - | `agent.status_changed`, `chat.assigned` | agents.ts |
| POST | `/v1/auth/demo` | DemoSignIn, Session | - | `auth.demo_denied`, `auth.demo_signed_in` | auth.ts |
| POST | `/v1/auth/live` | LiveSignIn, Session | - | `auth.live_denied`, `auth.live_signed_in` | auth.ts |
| GET | `/v1/auth/session` | SessionStatus | - | - | auth.ts |
| POST | `/v1/auth/sign-out` | SignOutResponse | - | `auth.signed_out` | auth.ts |
| GET | `/v1/auth/demo-users` | DemoUsers | - | - | auth.ts |
| GET | `/v1/chats` | ChatList | - | - | chats.ts |
| GET | `/v1/chats/:id` | ChatDetail | - | - | chats.ts |
| POST | `/v1/chats/:id/messages` | SendMessage, SendMessageResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/messages/check` | CheckDraft, CheckDraftResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/next-step/details` | NextStepDetails | - | - | chats.ts |
| GET | `/v1/chats/:id/audit` | ChatAuditTrail | - | - | chats.ts |
| POST | `/v1/chats/:id/articulator/articulate` | ArticulateRequest, ArticulateResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/articulator/keep` | ArticulatorKeep, ArticulatorKeepResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/waiting` | SetWaiting, SetWaitingResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/assist/feedback` | AssistFeedback, AssistFeedbackResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/messages/advise` | CheckDraft, AdviseDraftResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/hold/send` | HoldSendResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/hold/cancel` | HoldCancelResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/actions` | ChatAction, ChatActionResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/reveal` | RevealFieldBody, RevealResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/accounts/search` | AccountSearch, AccountSearchResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/inquiries` | AddInquiry, ChatDetail | - | - | chats.ts |
| POST | `/v1/chats/:id/inquiries/active` | SelectInquiry, AirisPanel | - | - | chats.ts |
| POST | `/v1/chats/:id/interventions` | Intervention, ChatActionResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/case` | OpenCase, OpenCaseResponse | - | - | chats.ts |
| POST | `/v1/chats/:id/playbook/confirm` | ConfirmPlaybookItem, ConfirmPlaybookResponse | - | - | chats.ts |
| GET | `/v1/chats/:id/playbooks/:playbookId` | PlaybookRun | - | - | chats.ts |
| GET | `/v1/chats/:id/gold-cases/:goldCaseId` | AssistGoldCase | - | - | chats.ts |
| GET | `/v1/knowledge/:id` | KnowledgeArticle | - | - | chats.ts |
| POST | `/v1/chats/:id/close` | CloseChat, CloseChatResponse | - | - | chats.ts |
| GET | `/v1/chats/:id/airis` | AirisPanel | - | - | chats.ts |
| GET | `/v1/customers/:id/journey` | Journey, Date | - | - | chats.ts |
| GET | `/v1/demo/scenario-sets` | DemoScenarioSets | - | - | demo.ts |
| GET | `/v1/demo/run` | DemoRunState | - | - | demo.ts |
| POST | `/v1/demo/run` | DemoRun, DemoRunState | - | - | demo.ts |
| POST | `/v1/demo/customer-message` | DemoCustomerMessage, DemoCustomerMessageResponse | - | `demo.customer_message` | demo.ts |
| GET | `/v1/demo/events` | DemoEvents | - | - | demo.ts |
| GET | `/v1/demo/chats/:id` | DemoChatView | - | - | demo.ts |
| POST | `/v1/evaluations` | StartEvaluation, StartEvaluationResponse | - | - | evaluations.ts |
| GET | `/v1/evaluations` | EvaluationListQuery, EvaluationList | - | - | evaluations.ts |
| GET | `/v1/evaluations/:id` | EvaluationDetail | - | - | evaluations.ts |
| POST | `/v1/evaluations/:id/recommendation/approve` | ApproveRecommendation, ApprovalConflict, ApproveRecommendationResponse | - | - | evaluations.ts |
| GET | `/v1/events` | - | - | - | events.ts |
| GET | `/v1/gold-cases/taxonomy` | GoldTaxonomy | - | - | goldCases.ts |
| GET | `/v1/gold-cases/sources` | GoldSourceQuery, GoldSourceList | - | - | goldCases.ts |
| GET | `/v1/gold-cases/prefill` | GoldPrefillQuery, GoldPrefill | - | - | goldCases.ts |
| GET | `/v1/gold-cases/queue` | GoldQueue | - | - | goldCases.ts |
| GET | `/v1/gold-cases` | GoldCaseListQuery | - | - | goldCases.ts |
| GET | `/v1/gold-cases/:id` | GoldCaseDetail | - | - | goldCases.ts |
| POST | `/v1/gold-cases` | GoldCaseSubmission, GoldWriteResponse | - | - | goldCases.ts |
| POST | `/v1/gold-cases/:id/revisions` | GoldCaseRevision, GoldWriteResponse, GoldCaseContent | - | - | goldCases.ts |
| POST | `/v1/gold-cases/:id/decision` | ReviewDecision, GoldWriteResponse | - | - | goldCases.ts |
| POST | `/v1/gold-cases/:id/withdraw` | Withdraw, GoldWriteResponse | - | - | goldCases.ts |
| GET | `/health` | Health | - | - | health.ts |
| GET | `/v1/meta` | Meta | - | - | health.ts |
| POST | `/v1/simulator/live/next` | LiveNextResponse | - | - | live.ts |
| POST | `/v1/simulator/live/chase` | - | - | - | live.ts |
| GET | `/v1/metrics/coverage` | CoverageMetrics, MetricsQuery | - | - | metrics.ts |
| GET | `/v1/metrics/spend` | SpendMetrics, SpendQuery | - | - | metrics.ts |
| GET | `/v1/metrics/routing` | RoutingMetrics, MetricsQuery | - | - | metrics.ts |
| GET | `/v1/metrics/improvements` | ImprovementsMetrics, MetricsQuery | - | - | metrics.ts |
| GET | `/v1/quality/articulator` | ArticulatorQuality | - | - | metrics.ts |
| GET | `/v1/monitoring/overview` | MonitoringOverview | - | - | monitoring.ts |
| GET | `/v1/monitoring/chats/:id` | InteractionEffortDetail | - | - | monitoring.ts |
| GET | `/v1/monitoring/report.csv` | - | - | `monitoring.report_downloaded` | monitoring.ts |
| GET | `/v1/observability/api` | - | - | - | observability.ts |
| GET | `/v1/observability/trace/:correlationId` | CorrelationId | - | - | observability.ts |
| GET | `/v1/settings/pacing` | PacingSettings | - | - | pacing.ts |
| PUT | `/v1/settings/pacing` | PacingSettingsUpdate, PacingSettings | `settings.manage` | - | pacing.ts |
| GET | `/v1/playbooks` | PlaybookListQuery | - | - | playbooks.ts |
| GET | `/v1/playbooks/:id` | PlaybookDetail | - | - | playbooks.ts |
| POST | `/v1/playbooks/draft` | PlaybookDraftRequest, PlaybookDraftResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks` | PlaybookSubmission, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/revisions` | PlaybookSubmission, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/decision` | ReviewDecision, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/withdraw` | Withdraw, GoldWriteResponse | - | - | playbooks.ts |
| POST | `/v1/playbooks/:id/stp` | StpFlag, GoldWriteResponse | - | - | playbooks.ts |
| GET | `/v1/reviews` | ReviewListQuery, ReviewQueue | - | - | reviews.ts |
| POST | `/v1/reviews/:id` | ReviewSubmission, ReviewResponse | - | - | reviews.ts |
| GET | `/v1/settings` | - | - | - | settings.ts |
| PUT | `/v1/settings` | DisplaySettingsUpdate | `settings.manage` | - | settings.ts |
| GET | `/v1/settings/chat-timing` | ChatTimingSettings | - | - | settings.ts |
| PUT | `/v1/settings/chat-timing` | ChatTimingSettingsUpdate, ChatTimingSettings | `settings.manage` | - | settings.ts |
| GET | `/v1/settings/reply-consolidation` | ReplyConsolidationSettings | - | - | settings.ts |
| PUT | `/v1/settings/reply-consolidation` | ReplyConsolidationSettingsUpdate, ReplyConsolidationSettings | `settings.manage` | - | settings.ts |
| GET | `/v1/settings/history` | - | - | - | settings.ts |
| POST | `/v1/simulator/customer-turn` | CustomerTurnRequest, CustomerTurnResponse | - | `simulator.customer_turn` | simulator.ts |
| POST | `/v1/simulator/survey-reply` | SurveyReplyRequest | - | - | simulator.ts |
| POST | `/v1/simulator/chats/:id/quiet` | SimulatorQuiet, SimulatorQuietResponse | - | `simulator.customer_quiet`, `airis.updated` | simulator.ts |
| POST | `/v1/simulator/chats/:id/another-account` | SimulatorAnotherAccountResponse | - | `simulator.another_account` | simulator.ts |
| GET | `/v1/simulator/chats/:id/inquiry-turn` | SimulatorInquiryTurn | - | - | simulator.ts |
| GET | `/v1/simulator/chats/:id/articulator-turn` | SimulatorArticulatorTurn | - | - | simulator.ts |
| POST | `/v1/simulator/chats/:id/inquiries/:number/authorise` | SimulatorAuthoriseResponse | - | - | simulator.ts |
| POST | `/v1/simulator/email` | SimulatorEmailResponse | - | `simulator.email_requested` | simulator.ts |
| POST | `/v1/surveys` | SendSurvey, SendSurveyResponse | - | - | surveys.ts |
| GET | `/v1/surveys` | SurveyListQuery | - | - | surveys.ts |
| GET | `/v1/surveys/:id` | SurveyDetailResponse | - | - | surveys.ts |
| POST | `/v1/surveys/mailbox/read` | ReadMailbox, MailboxReadResponse | - | - | surveys.ts |
| GET | `/v1/settings/validation` | ValidationGovernance | - | - | validationSettings.ts |
| PUT | `/v1/settings/validation` | ValidationGovernance | `settings.manage` | `settings.updated` | validationSettings.ts |
| GET | `/v1/settings/whatsapp-rates` | WhatsAppRateSettings | - | - | validationSettings.ts |
| PUT | `/v1/settings/whatsapp-rates` | WhatsAppRateSettings | `settings.manage` | `settings.updated` | validationSettings.ts |
| POST | `/v1/channels/whatsapp/webhook` | WhatsAppWebhook | - | - | webhook.ts |
| POST | `/v1/channels/live-chat/webhook` | LiveChatWebhook | - | - | webhook.ts |
| POST | `/v1/channels/email/inbound` | EmailInbound | - | - | webhook.ts |
| GET | `/v1/whatsapp-cost/overview` | WaOverview | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/roi` | WaRoi | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/baseline` | WaBaseline | - | - | whatsappCost.ts |
| PUT | `/v1/whatsapp-cost/baseline` | - | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/reconciliation` | WaReconciliation | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/interventions` | WaInterventionQuery, WaInterventionList | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/llm-calls` | WaLlmCallQuery, WaLlmCallList | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/service-messages` | WaServiceMessageQuery, WaServiceMessageList | - | - | whatsappCost.ts |
| GET | `/v1/whatsapp-cost/export/:file` | WaExportKind | - | - | whatsappCost.ts |
