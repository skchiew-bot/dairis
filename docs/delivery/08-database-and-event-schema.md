# 08 Â· Database and Event Schema

Two kinds of record back the demo: SQLite tables (Drizzle, `packages/db`) and server events (the `Event` union in `packages/contracts`,
streamed over Server-Sent Events). The tables and events below are generated from the code; this page adds what the generator cannot see.

## 1. Rules That Hold the Schema Together

| Rule | Where it is enforced |
| --- | --- |
| A table is declared twice: `packages/db/src/schema.ts` (Drizzle, for queries) and `packages/db/src/ddl.ts` (the SQL that creates it). | `packages/db` test fails when they differ. |
| Four tables are append-only: `audit_events`, `ai_usage`, `wa_service_messages`, `reply_interventions`. | SQLite triggers refuse every UPDATE and any DELETE inside the retention period. |
| Every audit row and AI usage row carries the request's `correlation_id`. | `writeAudit` and the AI usage writer read it from the request context (`apps/api/src/observability/correlation.ts`). |
| Masked fields (name, NRIC, phone) are stored on `customers` and leave only through the reveal route. | `POST /v1/chats/:id/reveal`, audited `chat.field_revealed`. |
| Every customer is fictional: NRIC place-of-birth codes 18, 19 or 20 and phones in a 000 block. | `packages/scenarios` validation refuses anything else at load time. |
| An event is validated against the union before it is sent. | `EventBus.publish` parses with `Event`. |
| A Simulator session never sees Live events, and the other way round. | `apps/api/src/routes/events.ts` filters by world and by agent. |

## 2. What Each Capability Writes

| Capability | Tables | Events | Audit actions |
| --- | --- | --- | --- |
| Focus and effort (5.1, 5.2) | `focus_signals` | `activity.updated` | `activity.signals_recorded` |
| Send cooldown (5.3) | `audit_events` | `chat.waiting_changed` | `chat.send_pause_exception`, `chat.send_pause_override` |
| Pending party (5.4) | `chats` (waiting columns) | `chat.waiting_changed` | `chat.waiting_set`, `chat.pending_party_detected` |
| Burst and consolidation (5.5, 5.7) | `reply_interventions` | `reply.hold_changed` | `chat.burst_guard_warned`, `chat.burst_guard_overridden`, `chat.message_held`, `chat.hold_sent`, `chat.hold_cancelled`, `chat.optimization_advised`, `chat.optimization_decided` |
| Validation (5.6) | `audit_events` (the decision log, with prompt and model version) | `airis.check` | `chat.response_validated`, `chat.validation_acknowledged`, `chat.message_blocked`, `chat.draft_checked` |
| WhatsApp cost (5.7) | `wa_service_messages`, `settings` (rates) | - | `whatsapp_cost.exported`, `whatsapp_cost.baseline_change_refused`, `settings.updated` |
| Struggle and help (5.8) | `audit_events` | `airis.struggle_changed` | `airis.struggle_changed`, `airis.assist_offered`, `airis.assist_feedback` |
| Gold Cases and playbooks (5.9) | `gold_cases`, `gold_case_versions`, `playbooks`, `playbook_versions` | `guidance.updated` | `gold_case.submitted`, `gold_case.revised`, `gold_case.<decision>`, `gold_case.withdrawn`, `gold_case.viewed`, `playbook.*` |
| AI calls | `ai_usage` (tokens, cost, latency, model, prompt version, cache hit) | - | `ai.call`, `ai.cache_hit` |
| Settings | `settings` | - | `settings.updated` with `area`, `before` and `after` |
| Access | - | - | `access.denied`, `auth.*` |
| Demo Control Center | all of the above, through the real routes | `demo.run_started` | `demo.run_started`, `demo.customer_message`, `demo.reset` |

## 3. Audit Action Catalogue

Every `audit_events.action` name the API writes (literal names found in `apps/api/src`; names built from a value are shown with `<â€¦>`).

`chat.action.<type>` Â· `gold_case.<decision>` Â· `playbook.<decision>` Â· `gold_case.withdrawn` Â· `playbook.withdrawn`

`access.denied`Â`activity.signals_recorded`·`agent.status_changed`Â`ai.cache_hit`·`ai.call`Â`airis.abuse_detected`·`airis.abuse_warning`Â`airis.assist_feedback`·`airis.assist_offered`Â`airis.inquiry_verified`·`airis.kept_warm`Â`airis.step_run`·`airis.struggle_changed`Â`airis.suggestion_fallback`·`airis.supervisor_alerted`Â`airis.verified`·`articulator.articulated`Â`articulator.draft_flagged`·`articulator.level_lowered`Â`articulator.reply_not_understood`·`articulator.reply_understood`Â`articulator.version_kept`·`articulator.version_used`Â`auth.demo_denied`·`auth.demo_signed_in`Â`auth.live_denied`·`auth.live_signed_in`Â`auth.signed_out`·`case.opened`Â`chat.account_search`·`chat.action.request_authorisation`Â`chat.action.verify_identity`·`chat.burst_guard_overridden`Â`chat.burst_guard_warned`·`chat.closed`Â`chat.closed_no_response`·`chat.draft_checked`Â`chat.field_revealed`·`chat.hold_cancelled`Â`chat.hold_sent`·`chat.inquiry_added`Â`chat.inquiry_authorisation_requested`·`chat.inquiry_selected`Â`chat.message_blocked`·`chat.message_debounced`Â`chat.message_held`·`chat.message_sent`Â`chat.next_step_details_retrieved`·`chat.next_step_flagged`Â`chat.next_step_given`·`chat.next_step_overridden`Â`chat.optimization_advised`·`chat.optimization_decided`Â`chat.pending_party_detected`·`chat.reminder_sent`Â`chat.response_validated`·`chat.reveal_denied`Â`chat.send_pause_exception`·`chat.send_pause_override`Â`chat.validation_acknowledged`·`chat.waiting_set`Â`demo.customer_message`·`demo.reset`Â`demo.run_started`·`evaluation.created`Â`evaluation.duplicate_ignored`·`evaluation.recommendation_approved`Â`gold_case.identifiers_blocked`·`gold_case.revised`Â`gold_case.submitted`·`gold_case.viewed`Â`inquiry.authorisation_granted`·`insight.created`Â`live.budget_reached`·`live.customer_arrived`Â`live.customer_chased`·`monitoring.report_downloaded`Â`playbook.drafted`·`playbook.item_confirmed`Â`playbook.revised`·`playbook.stp_flagged`Â`playbook.submitted`·`playbook.suspended`Â`settings.updated`·`simulator.another_account`Â`simulator.customer_quiet`·`simulator.customer_turn`Â`simulator.email_requested`·`simulator.survey_reply`Â`survey.duplicate_ignored`·`survey.held`Â`survey.mailbox_read`·`survey.reply_read`Â`survey.sent`·`webhook.message_received`Â`webhook.unknown_customer`·`whatsapp_cost.baseline_change_refused`Â`whatsapp_cost.exported`

## 4. Tables and Events (Generated)

Run `node scripts/db-schema.mjs` to regenerate.


### Tables (23)

#### agents

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| name | TEXT | required |
| team | TEXT | required |
| status | TEXT | required; one of available, offline |
| status_since | TEXT | required |
| live_status | TEXT | required; default 'offline'; one of available, offline |
| live_status_since | TEXT | required; default '' |
| max_slots | INTEGER | required |
| role | TEXT | required; default 'Agent' |
| permissions | TEXT | required; default '[]' |

#### customers

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| name_masked | TEXT | required |
| name_full | TEXT | required |
| nric_masked | TEXT | required |
| nric_full | TEXT | required |
| phone_masked | TEXT | required |
| phone_full | TEXT | required |
| account | TEXT | required |
| address | TEXT | - |
| account_no | TEXT | - |
| email | TEXT | - |
| passport_masked | TEXT | - |
| passport_full | TEXT | - |

#### tickets

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| customer_id | TEXT | required; references customers |
| status | TEXT | required; one of open, resolved, disputed |
| category | TEXT | required |
| assigned_to | TEXT | - |
| opened_at | TEXT | required |
| closed_at | TEXT | - |

#### contacts

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| customer_id | TEXT | required; references customers |
| channel | TEXT | required |
| started_at | TEXT | required |
| summary | TEXT | required |
| ticket_id | TEXT | - |

#### chats

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| customer_id | TEXT | required; references customers |
| agent_id | TEXT | references agents |
| scenario_id | TEXT | required |
| world | TEXT | required; default 'telco'; one of telco, ewallet |
| channel | TEXT | required; default 'whatsapp'; one of whatsapp, live_chat, email |
| section | TEXT | required; one of pulse, active, warm, ended |
| step | INTEGER | required |
| verified | INTEGER | required |
| emotion | TEXT | - |
| close_reason | TEXT | - |
| case_action | TEXT | - |
| state | TEXT | required; default '{}' |
| created_at | TEXT | required |

#### messages

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| chat_id | TEXT | required; references chats |
| sender | TEXT | required; one of customer, agent, airis |
| text | TEXT | required |
| tag | TEXT | - |
| check_result | TEXT | - |
| sent_at | TEXT | required |
| inquiry | INTEGER | - |

#### chat_inquiries

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| chat_id | TEXT | required; references chats |
| number | INTEGER | required |
| customer_id | TEXT | required; references customers |
| topic | TEXT | required |
| relation | TEXT | required; one of same_owner, third_party |
| source_message_id | TEXT | - |
| verify_requested | INTEGER | required; default 0 |
| verify_passed | INTEGER | required; default 0 |
| verified | INTEGER | required; default 0 |
| authorisation | TEXT | required; default 'not_needed'; one of not_needed, requested, granted |
| created_at | TEXT | required |
| created_by | TEXT | required |

#### interventions

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| chat_id | TEXT | required; references chats |
| kind | TEXT | required; one of message_block, abuse_warning, policy_close |
| number | INTEGER | - |
| original | TEXT | - |
| rewrite | TEXT | - |
| at | TEXT | required |

#### incidents

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| chat_id | TEXT | required; references chats |
| kind | TEXT | required |
| supervisor_alerted | INTEGER | required |
| evidence_ref | TEXT | - |
| at | TEXT | required |

#### surveys

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| ticket_id | TEXT | required |
| customer_id | TEXT | required; references customers |
| status | TEXT | required; one of held, sent, replied |
| held_reason | TEXT | - |
| sent_at | TEXT | - |
| score | INTEGER | - |
| reply_text | TEXT | - |
| sentiment | TEXT | - |
| themes | TEXT | - |
| effort | TEXT | - |
| replied_at | TEXT | - |
| reply_message_id | TEXT | - |
| message_id | TEXT | - |
| send_error | TEXT | - |

#### evaluations

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| source | TEXT | required; one of survey, post_call, live |
| survey_id | TEXT | - |
| agent_name | TEXT | - |
| channel | TEXT | required |
| finding | TEXT | required |
| rationale | TEXT | required |
| evidence | TEXT | required |
| rubric_version | TEXT | required |
| model_version | TEXT | required |
| confidence | REAL | required |
| route | TEXT | required; one of distilled_only, reference_model, human_reviewer |
| recommendation | TEXT | - |
| risk | TEXT | required; one of low, high |
| approved_by | TEXT | - |
| approved_at | TEXT | - |
| chat_id | TEXT | - |
| stages | TEXT | - |
| created_at | TEXT | required |

#### reviews

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| evaluation_id | TEXT | required; references evaluations |
| reviewer | TEXT | required |
| outcome | TEXT | required; one of upheld, overridden |
| reason | TEXT | - |
| rubric_change | TEXT | - |
| knowledge_change | TEXT | - |
| at | TEXT | required |

#### review_followups

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| evaluation_id | TEXT | required; references evaluations |
| review_id | TEXT | required; references reviews |
| kind | TEXT | required; one of coaching, rubric_proposal, calibration_case, knowledge_update |
| text | TEXT | required |
| at | TEXT | required |

#### ai_usage (append-only)

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| evaluation_id | TEXT | - |
| task | TEXT | required |
| provider | TEXT | required |
| model | TEXT | required |
| tokens_in | INTEGER | required |
| tokens_out | INTEGER | required |
| transcription_min | REAL | required |
| cost_rm | REAL | required |
| at | TEXT | required |
| chat_id | TEXT | - |
| tokens_cached | INTEGER | required; default 0 |
| full_history_tokens_est | INTEGER | - |
| cache_hit | INTEGER | required; default 0 |
| correlation_id | TEXT | - |
| prompt_version | TEXT | - |
| latency_ms | INTEGER | - |

Indexes: `ai_usage_chat` (chat_id), `ai_usage_task` (task, at), `ai_usage_page` ((NOT (id >= 'use-wa-' AND id < 'use-wa.').

#### focus_signals

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| person_id | TEXT | required |
| tab_id | TEXT | required |
| surface | TEXT | required; one of workbench, monitoring |
| world | TEXT | required; one of telco, ewallet |
| kind | TEXT | required |
| chat_id | TEXT | - |
| at | TEXT | required |
| received_at | TEXT | required |

Indexes: `focus_signals_person` (person_id, at), `focus_signals_chat` (chat_id, at).

#### audit_events (append-only)

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| actor | TEXT | required |
| action | TEXT | required |
| target | TEXT | - |
| payload | TEXT | - |
| at | TEXT | required |
| correlation_id | TEXT | - |

Indexes: `audit_events_correlation` (correlation_id).

#### settings

| Column | Type | Notes |
| --- | --- | --- |
| key | TEXT | primary key |
| value | TEXT | required |

#### gold_cases

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| source_type | TEXT | required; one of qa_interaction, resolved_case, authored_example |
| source_ref | TEXT | - |
| status | TEXT | required; one of pending_review, approved, returned, withdrawn |
| live_version | INTEGER | - |
| created_by | TEXT | required |
| created_at | TEXT | required |

#### gold_case_versions

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| gold_case_id | TEXT | required; references gold_cases |
| version | INTEGER | required |
| status | TEXT | required; one of pending_review, approved, returned, superseded, withdrawn |
| content | TEXT | required |
| highlighted_turns | TEXT | required; default '[]' |
| evidence | TEXT | required |
| submitted_by | TEXT | required |
| submitted_at | TEXT | required |
| assigned_reviewer | TEXT | required |
| decided_by | TEXT | - |
| decided_at | TEXT | - |
| decision_note | TEXT | - |

#### playbooks

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| status | TEXT | required; one of pending_review, approved, returned, withdrawn |
| live_version | INTEGER | - |
| created_by | TEXT | required |
| created_at | TEXT | required |

#### wa_service_messages (append-only)

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| at | TEXT | required |
| month | TEXT | required |
| number_id | TEXT | required |
| queue | TEXT | required |
| conversation_id | TEXT | required |
| sender | TEXT | required; one of agent, airis, bot |
| text | TEXT | required |
| avoidable_rule | TEXT | - |
| charged | INTEGER | required |

Indexes: `wa_service_messages_month` (month, number_id, queue, charged, avoidable_rule), `wa_service_messages_queue` (queue, conversation_id), `wa_service_messages_conversation` (conversation_id, queue), `wa_service_messages_count` (month, number_id, queue, conversation_id), `wa_service_messages_avoidable` (avoidable_rule, month), `wa_service_messages_page` ((id >= 'wa-live-' AND id < 'wa-live.').

#### reply_interventions (append-only)

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| at | TEXT | required |
| chat_id | TEXT | required |
| queue | TEXT | required |
| number_id | TEXT | required |
| actor_type | TEXT | required; one of agent, airis, bot |
| actor_id | TEXT | required |
| kind | TEXT | required |
| rule | TEXT | - |
| originals | TEXT | required; default '[]' |
| final_text | TEXT | - |
| messages_avoided | INTEGER | required; default 0 |
| advice_id | TEXT | - |
| recommendation | TEXT | - |
| approved_by | TEXT | - |
| approved_at | TEXT | - |
| outcome | TEXT | one of confirmed, estimated |

Indexes: `reply_interventions_at` (at), `reply_interventions_chat` (chat_id, at), `reply_interventions_queue` (queue, at), `reply_interventions_kind` (kind, at), `reply_interventions_rule` (rule, at), `reply_interventions_page` ((id >= 'wai-live-' AND id < 'wai-live.').

#### playbook_versions

| Column | Type | Notes |
| --- | --- | --- |
| id | TEXT | primary key |
| playbook_id | TEXT | required; references playbooks |
| version | INTEGER | required |
| status | TEXT | required; one of pending_review, approved, returned, superseded, withdrawn |
| content | TEXT | required |
| resolved_differences | TEXT | required; default '[]' |
| submitted_by | TEXT | required |
| submitted_at | TEXT | required |
| assigned_reviewer | TEXT | required |
| decided_by | TEXT | - |
| decided_at | TEXT | - |
| decision_note | TEXT | - |

### Append-Only Tables

`reply_interventions`, `wa_service_messages`, `ai_usage`, `audit_events`: a trigger refuses every UPDATE, and another refuses DELETE of a row younger than the retention period (`replyConsolidation.retentionDays`, default 2555 days).

### Server Events (26)

Published on the event bus and streamed by `GET /v1/events`; each is validated against the union before it is sent.

| Type | Fields |
| --- | --- |
| `agent.status_changed` | agentId, status, at, world |
| `chat.assigned` | chatId, agentId, section |
| `message.received` | chatId, from, text |
| `airis.pulse_sent` | chatId |
| `airis.verified` | chatId, passed, of, inquiry |
| `airis.check` | chatId, check |
| `airis.abuse_warning` | chatId, number |
| `airis.supervisor_alerted` | chatId, reason |
| `airis.updated` | chatId, emotion, caseCheck |
| `chat.closed` | chatId, reason, incidentId |
| `survey.sent` | surveyId, ticketId, world |
| `survey.replied` | surveyId, score |
| `evaluation.created` | evaluationId, route |
| `review.completed` | reviewId, outcome |
| `survey.held` | surveyId, ticketId, reason |
| `survey.mailbox_read` | read, insights, evaluations, world |
| `insight.created` | surveyId, score, sentiment, evaluationId |
| `evaluation.approved` | evaluationId, approver, auditId |
| `guidance.updated` | kind, id, reason |
| `chat.reminder_sent` | chatId, number, of |
| `chat.waiting_changed` | chatId, waitingOn, waitLevel |
| `reply.hold_changed` | chatId, status |
| `activity.updated` | personId |
| `demo.run_started` | setId, startedAt |
| `airis.struggle_changed` | chatId, agentId, level, likelyCause |
| `simulator.email_requested` | scenarioId |
