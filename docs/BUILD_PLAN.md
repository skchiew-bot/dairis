# Airis with Daisy Demo: Build Plan

8 December 2026 · Chiew Sin Kwang · Living copy: [Claude Doc](https://claude.ai/artifact/1EU6nynPFr2G4ctxnuVruF)

## Status

| Phase | Work | Status |
| --- | --- | --- |
| 0 | Setup: workspace, three processes, Mailpit, CLAUDE.md, reference screens | Done |
| 1 | Data and seed: schema, seed from scenarios, `pnpm db:reset` | Done |
| 2 | API core and events | Done |
| 3 | Login and Agent Workbench | Done |
| 4 | Simulator and live Airis logic | Done |
| 5 | Caira and evaluations | Done (real Mailpit check on the demo laptop) |
| 6 | Quality and ROI | Done |
| 7 | Real model and free text | Built against fake Claude and OpenAI servers (needs a real key to verify live) |
| 8 | Demo hardening | Done: 23 acceptance tests green three runs in a row, offline check, `pnpm demo`, backup video (re-record on the demo laptop with real Mailpit) |
| After 8 | Workbench redesign (Option 1) | Done: split inbox, dark header, blocked draft flow, open case and Airis column. See `README.md` (design notes) |
| After 8 | Gold Cases and Playbooks | Done: Gold Case library and review, Playbooks, Agent Brief in the Airis column. See `docs/gold-cases.md` |
| After 8 | WhatsApp reply consolidation and send pause | Done: quick follow-ups held and sent as one message, WhatsApp Cost tab, Message Sent and Send pause. See `docs/reply-consolidation.md`, `docs/send-pause.md` |
| After 8 | Multiple inquiries and Find an Account | Done: several inquiries in one chat, each with its own checks. See `docs/multi-inquiry.md` |
| After 8 | Articulator and the Articulate button | Done: writes for the customer, reader card, draft check, and an on-demand rewrite in Simulator and Live. See `docs/articulator.md`, `docs/articulate-button.md` |
| After 8 | Waiting for Agent / Waiting for Customer switch | Done: one toggle beside Send. See `docs/waiting-switch.md` |
| After 8 | Inbox reminders and moods | Done: nine moods, waiting filters, reminders, auto-close and realistic reply times. See `docs/inbox-reminders-moods.md`, `docs/realistic-replies.md` |
| After 8 | No Next Step check and chat Audit Trail | Done: Airis asks for a next step before close; each chat has an Audit Trail. See `docs/next-step-audit-trail.md` |
| After 8 | Live mode | Done: Sutera Pay AI customers, Live sign-in, knowledge base, Kept Warm messages, Live customers chase the agent. See `docs/live-ewallet.md` |
| After 8 | Live gaps | Done: Case Check, No Next Step, Live tests and `pnpm live:smoke`. See `docs/live-ewallet.md` |
| After 8 | Hosted deploy on Dokploy | Done: one container behind a Cloudflare Tunnel. See `docs/DEPLOY.md` |
| After 8 | Caira surveys for Live | Done: Close Chat in Live once the next step is given; a resolved Live chat gets a Sutera Pay survey by email from its own survey address; the AI customer replies, Caira reads the reply, and a low score starts an Airis evaluation; the Caira screen opens in Live and shows Live surveys only. See `docs/live-ewallet.md` |
| After 8 | Real-time behavioural intelligence | Done: focus time, sessions and switching, Effort to Resolution without double counting, struggle signals, pending party, 30 s send cooldown with controlled exceptions, burst detection, nine-criterion response validation with governed levels, and optimization advice with agent approval. See `docs/delivery/06-airis-enhancements.md` |
| After 8 | Agent Monitoring, Demo Control Center and governance | Done: Agent Monitoring dashboard and report, Demo Control Center for sets A to D, correlation ids, RBAC on settings, Settings History, latency and AI cost monitoring. See `docs/delivery/` (12 delivery documents) and `docs/delivery/10-feature-readiness-matrix.md` for the honest status |

Phases 0 to 8 are the original plan and stay as written. Phase 7 is still verified only against fake servers until `pnpm live:smoke` runs once with a real key (see Open Items).

## Decisions and Scope

Build the Airis with Daisy demo as a fresh TypeScript repo (`skchiew-bot/dairis`) that runs entirely on one laptop, on simulated data, with no internet needed on the day. The canvas mock-up stays the judging demo until this build passes the acceptance tests below.

| Decision | Choice | Why |
| --- | --- | --- |
| Where it runs | Localhost, one laptop, Docker Desktop for Mailpit. This is the primary judged path | No cloud approval needed; the same containers move to any cloud later |
| Hosted demo | One container on Dokploy behind a Cloudflare Tunnel, Mailpit inside it (see `docs/DEPLOY.md`). A secondary path | Lets judges try it from a browser; the laptop stays the path that works with Wi-Fi off |
| Data | Simulated only: fictional Malaysian customers, scripted scenarios | Live Daisy, WhatsApp and ticketing need approval; the demo must never reach a real record |
| Codebase | New repo, not the Daisy codebase | Keeps production code and approvals out of scope; the API contract mirrors Daisy's so it can be pointed at Daisy later |
| Language and stack | TypeScript end to end: React + Vite web app, Fastify API, SQLite through Drizzle ORM | One language for Claude Code; SQLite needs no install and swaps to Postgres later |
| Live updates | Server-Sent Events from API to browser | Simpler than WebSockets for one-way events; agent actions stay plain REST |
| Email for Caira | Mailpit in Docker: real SMTP send, real mailbox read | The survey loop actually sends and reads email, locally |
| AI | Provider interface with three adapters: Mock (default), OpenAI, Anthropic | Mock keeps the demo working offline; a key in `.env` switches to a real model |
| Sign-in | Demo sign-in as Chiew, with the Simulator and Live Production choice | Live Production was approved by the owner. It is switched on only by environment variables (`LIVE_PRODUCTION_ENABLED`, `LIVE_USERNAME`, `LIVE_PASSWORD_HASH`) and stays off by default (sign-in returns 403) |

**In scope:** every screen in the mock-up (Login, Agent Workbench, Caira Survey Insights, Quality and ROI) and every feature in the APICTA submission, driven by a real API, database, event stream and simulator.

**Out of scope:** connections to live Daisy, Meta WhatsApp, the ticketing system and real customer data; multi-tenancy; load beyond one demo session. Live Production is still a simulation: its Sutera Pay customers are played by the model and every record is fictional. A hosted demo now exists (see Decisions) but only as a secondary path.

**Effort estimate:** about 6 to 8 working days for one developer directing Claude Code, for Phases 0 to 8. This is an estimate, not a measured figure. The work after Phase 8 was not estimated.

## Architecture

```mermaid
flowchart TB
  web["Web App · React + Vite · :5173<br/>Login · Agent Workbench · Gold Cases · Caira Survey Insights · Quality and ROI"]
  subgraph api["Airis API · Fastify · :4000"]
    chats["Chats and Routing<br/>slots, Pulse Check, verify"]
    live["Airis Live Checks<br/>message check, abuse policy"]
    journey["Journey and Case Check<br/>new, reopen or follow-up"]
    caira["Caira Surveys<br/>send by email, read replies"]
    evals["Evaluations<br/>escalation, approval, audit"]
    metrics["Metrics and ROI<br/>spend, coverage, calibration"]
  end
  sim["Chat Simulator · :4100<br/>plays the customers"]
  db[("SQLite · ./data/airis.db")]
  ai["AI Provider<br/>Mock by default, OpenAI or Anthropic"]
  mail["Mailpit (Docker)<br/>SMTP :1025 · UI :8025"]
  web <-->|"REST actions · live events over SSE"| api
  sim -->|webhooks| api
  api -->|reads, writes| db
  api -->|prompts| ai
  api <-->|send, read| mail
  sim -->|survey replies by email| mail
```

The web app only talks to the Airis API; everything else talks through the API, so a later move to live Daisy changes adapters, not screens. The simulator posts customer messages in the shape of a WhatsApp webhook, so swapping it for the real gateway later is a configuration change.

| Process | Port | Started By |
| --- | --- | --- |
| Web app | 5173 | `pnpm dev` |
| Airis API | 4000 | `pnpm dev` |
| Chat simulator | 4100 | `pnpm dev` |
| Mailpit SMTP and UI | 1025, 8025 | `docker compose up -d` |
| SQLite | `./data/airis.db` | `pnpm db:reset` |

**Two worlds.** The telco world (Kirana Mobile, scripted, Simulator sign-in) and the ewallet world (Sutera Pay, played by the model, Live sign-in) are separate. Each chat, route and event stream serves only the session's world, and slots are counted per world. Details are in `docs/live-ewallet.md`.

**Hosted demo.** The Dockerfile builds one image that runs the web app (served by the API on port 4000), the API, the simulator and Mailpit. Mailpit listens inside the container only. See `docs/DEPLOY.md`; `docker-compose.deploy.yml` runs Mailpit as its own service instead.

## Repository Layout

```text
dairis/
  CLAUDE.md                  rules for Claude Code
  docker-compose.yml         Mailpit (local)
  docker-compose.deploy.yml  hosted demo with Mailpit as its own service
  Dockerfile                 one-container hosted demo
  .env.example               ports, AI provider and keys, SMTP, simulator timing
  apps/
    web/                     React + Vite; src/brand holds tokens and logo files
    api/                     Fastify; routes/, then airis/, caira/, ai/, audit/ from Phase 2
    simulator/               customer bots
  packages/
    contracts/               zod schemas + types for every request, response and event
    db/                      Drizzle schema, DDL, seed, reset
    scenarios/               data/*.yaml: chats, surveys, quality, metrics; validated loader
  docs/
    BUILD_PLAN.md            this file
    reference/               the four canvas screens
    *.md                     one design note per feature added after Phase 8, plus DEPLOY.md
  data/                      airis.db (git-ignored)
```

## Data Model and Seed Data

Thirteen tables at the start; later features added more (settings, Gold Cases and Playbooks with versions, chat inquiries, WhatsApp service messages, reply interventions, review follow-ups). `packages/db/src/schema.ts` and `ddl.ts` are the source of truth. Personal fields are stored masked; the full value sits in a separate column read only through the audited reveal endpoint.

| Table | Key Fields | Feeds |
| --- | --- | --- |
| `agents` | id, name, status, status_since, max_slots (3 for Chiew) | Availability, slot count |
| `customers` | name, NRIC and phone, each masked and full; account; address | Customer Details card |
| `contacts` | customer, channel, started_at, summary, ticket | Customer Journey timeline |
| `tickets` | customer, status (open, resolved, disputed), category, opened, closed | Case Check, ticket draft |
| `chats` | customer, agent, scenario, section (pulse, active, warm, ended), step, verified, emotion, close_reason, case_action | Inbox, chat header |
| `messages` | chat, sender (customer, agent, airis), text, tag, check_result | Conversation |
| `interventions` | chat, kind (message_block, abuse_warning, policy_close), number, original, rewrite | Blocked message, abuse card |
| `incidents` | chat, kind, supervisor_alerted, evidence_ref | Abuse incident log |
| `surveys` | ticket, customer, status (held, sent, replied), score, reply, sentiment, themes, effort | Caira Survey Insights |
| `evaluations` | source (survey, post_call, live), finding, rationale, evidence, rubric and model versions, confidence, route, recommendation, risk, approved_by | Evaluation cards, review queue |
| `reviews` | evaluation, reviewer, outcome (upheld, overridden), reason, rubric_change, knowledge_change | Calibration tab |
| `ai_usage` | evaluation, task, provider, model, tokens in and out, transcription minutes, cost | Spend and ROI |
| `audit_events` | actor, action, target, payload, at | Every change and every reveal |

**Seed (done):** `pnpm db:reset` rebuilds the database from `packages/scenarios` in under 100 ms. Start state: 1 agent (Chiew, offline, 3 slots), 7 customers, 8 prior contacts, 6 tickets, 4 historical survey replies, 6 evaluations of which 3 wait for a human reviewer, and no chats. Today's chats, and the surveys sent or held when they close, are created live. Every NRIC uses an unissued place-of-birth code and every phone a 000 block, enforced by validation.

## API Contract and Events

Defined once in `packages/contracts` (zod); the API bar on each screen shows the last call and its response.

| Method and Path | Does | Main Response or Event |
| --- | --- | --- |
| `POST /v1/auth/demo` | Demo sign-in as Chiew in Simulator mode | session; production mode always returns 403 and points to the Live sign-in |
| `POST /v1/auth/live` | Live sign-in with username and password | session in the ewallet world; 403 when `LIVE_PRODUCTION_ENABLED` is not `true`; 401 on a wrong password; 429 after 5 failures in 10 minutes |
| `POST /v1/agents/{id}/status` | Available or offline | `agent.status_changed` |
| `POST /v1/channels/whatsapp/webhook` | Simulator delivers a customer message | `message.received`, `chat.assigned` |
| `GET /v1/chats?agent=` | Inbox with sections | chats with section, emotion, last message |
| `GET /v1/customers/{id}/journey` | Contacts across channels | contacts, case check verdict, confidence, reasons |
| `POST /v1/chats/{id}/actions` | pulse_check, verify_identity | `airis.pulse_sent`, `airis.verified` |
| `POST /v1/chats/{id}/messages` | Agent sends a reply | `airis.check` passed or blocked, with rewrite |
| `POST /v1/chats/{id}/reveal` | Show one masked field for 3 seconds | value with ttl 3; 403 before verification; audited |
| `POST /v1/chats/{id}/interventions` | Abuse warning 1 or 2 | `airis.abuse_warning` |
| `POST /v1/chats/{id}/close` | Close with reason | case action, incident id, survey sent or held |
| `POST /v1/surveys` | Send a Caira survey by email | `survey.sent` |
| `POST /v1/surveys/mailbox/read` | Read new replies from Mailpit | `survey.replied`, insights |
| `POST /v1/evaluations` | Start an evaluation from a survey, call or chat | finding, evidence, confidence, route |
| `POST /v1/evaluations/{id}/recommendation/approve` | Human approval for high risk | approver, time, audit id |
| `GET /v1/reviews?status=pending` | Human review queue | cases below threshold |
| `POST /v1/reviews/{id}` | Uphold or override with reason | coaching item or calibration case |
| `GET /v1/metrics/{coverage,spend,routing,improvements}` | Quality and ROI | figures for the month |
| `GET /v1/events` | SSE stream for the signed-in agent | every event above |

Routes added after Phase 8 (Gold Cases, inquiries, Articulator, reply consolidation and others) are listed in the doc for each feature.

Already live from Phase 0: `GET /health`, `GET /v1/meta`, and `GET /v1/events` with a heartbeat.

## Chat Simulator and Scenario Scripts

The simulator plays the customers; the API runs all Airis logic.

1. Agent sets status to Available; the simulator receives `agent.status_changed` over SSE.
2. It posts each scenario's first message to the webhook about 6 seconds apart (`SIM_ARRIVAL_SECONDS`) until the 3 slots are full; a fourth waits.
3. After each Airis or agent message it waits 1.5 to 3.5 seconds, then posts the scripted reply.
4. When Caira sends a survey email, it reads it from Mailpit and replies from the survey script.
5. `pnpm db:reset` returns everything to the start for the next judge.

| Scenario File | Shows | Ends As |
| --- | --- | --- |
| `chat-nadia-roaming.yaml` | Handover summary, Pulse Check, identity check, suggested reply, blocked promise and rewrite, new case linked to an old one | Resolved, survey sent |
| `chat-mei-ling-wifi.yaml` | Five contacts on four channels, disputed survey, reopened case, technician booked | Case open, survey held |
| `chat-jason-sim-abuse.yaml` | Two abuse warnings, supervisor alert, agent support, polite closure, incident | Closed under policy, case open |
| `chat-priya-plan.yaml` | Queue behaviour when all 3 slots are full | Assigned when a slot frees |

**Free-text mode** (Phase 7): with a real model set, a judge types any reply, the model plays the customer inside the scenario persona, and Airis checks run on the judge's actual words.

## AI Layer

Every Airis judgement goes through one interface; the key stays in the API process.

```ts
interface AirisModel {
  run<T>(task: AirisTask, input: unknown, schema: ZodSchema<T>): Promise<{
    output: T; confidence: number; model: string;
    tokensIn: number; tokensOut: number; costRm: number; latencyMs: number;
  }>;
}
```

| Task | Input | Output |
| --- | --- | --- |
| `handover_summary` | self-service path, first message | path, summary, intent, language |
| `message_check` | agent draft, chat so far, policy | passed or blocked, reason, rewrite |
| `abuse_detect` | customer message | abusive yes or no, severity |
| `emotion` | last customer messages | calm, concerned, angry or positive |
| `suggest_reply` | chat, tasks, knowledge | one reply |
| `case_check` | contacts, tickets, survey replies | new, reopen or follow-up, reasons, confidence |
| `survey_insight` | survey reply, case | score, sentiment, themes, effort |
| `evaluate` | transcript or chat, rubric | finding per criterion, evidence lines, rationale |

- **Providers.** `mock` returns the scripted answer for the scenario step, so every run is identical. `openai` and `anthropic` use structured JSON output validated against the same zod schema; a failed validation counts as low confidence. Model names come from `.env`.
- **Escalation.** Below the threshold (default 0.80) the task re-runs on the reference model; still below, it goes to the human review queue. High-risk recommendations always wait for human approval.
- **Audit and spend.** Every call writes `ai_usage` and `audit_events`; Quality and ROI reads its figures from these rows, so with a real provider the numbers become measured.
- **Live world.** Live chats run in the ewallet world (Sutera Pay), separate from the telco Simulator world. `AI_PROVIDER_LIVE` picks the provider for the customers and every AI task of Live chats; empty means the same as `AI_PROVIDER`. `LIVE_DAILY_BUDGET_RM` (default 10) is the day's Live AI spend at which new Live customers pause, and `LIVE_MAX_CUSTOMERS` (default 12) caps new customers per day. The Mock provider still plays the Live customers when there is no key, so Live opens with no model; its header pill then reads "AI Customers · Mock, No Model Key".
- **Data to the model.** Only simulated data exists here. Live data to an outside model needs the same approval as the live systems, and sends masked values only.

## Build Phases for Claude Code

Give Claude Code one phase at a time; do not start the next until the exit check passes.

1. **Phase 0 · Setup (done).** Workspace, three processes, Mailpit, `.env.example`, reference screens. Exit: `pnpm dev` starts three processes with no errors; Mailpit opens at localhost:8025.
2. **Phase 1 · Data and seed (done).** Drizzle schema, seed from `packages/scenarios`, `pnpm db:reset`. Exit: reset under 5 seconds with the start state above; tests pass.
3. **Phase 2 · API core and events (1 day).** Prompt: "Implement agents, webhook, chats, messages and the SSE stream from `packages/contracts`. Every changing route writes `audit_events`. Add contract tests." Exit: a curl to the webhook shows `chat.assigned` on the SSE stream and an audit row.
4. **Phase 3 · Login and Agent Workbench (1.5 days).** Prompt: "Build Login and Workbench to match `docs/reference/` exactly, using the brand tokens and Source Sans Pro. All data from the API; no hard-coded chats." Exit: side by side with the canvas, same layout and copy; going Available shows an empty inbox waiting for chats.
5. **Phase 4 · Simulator and live Airis logic (1 day).** Prompt: "Build the simulator from the Simulator section. In the API, implement automatic Pulse Check, three-question verification, the 3-second single reveal, message check with rewrite, the two-warning abuse policy and case check, all through the Mock provider." Exit: the three scenarios play to their end states without a page refresh.
6. **Phase 5 · Caira and evaluations (1 day).** Prompt: "Send surveys through Mailpit on resolution and hold them while a case is open. Read replies from Mailpit, create insights, start an evaluation on a score of 3 or below, apply escalation and human approval." Exit: the survey email is visible in Mailpit, the simulator's reply is read back, and the evaluation shows its route.
7. **Phase 6 · Quality and ROI (0.5 to 1 day).** Prompt: "Build the Quality and ROI screen from `docs/reference/`. Spend and routing come from `ai_usage`; the voice evaluation highlights evidence lines; the review queue writes `reviews`." Exit: overriding a review case changes the counts on screen and adds an audit row.
8. **Phase 7 · Real model and free text (1 day).** Prompt: "Add the OpenAI and Anthropic adapters with JSON output validated by the task schemas, and per-call cost metering. Add free-text mode where the model plays the customer inside the scenario persona." Exit: with a key set, a typed unprofessional reply is blocked and a rewrite offered; spend on Quality and ROI rises.
9. **Phase 8 · Demo hardening (0.5 day).** Prompt: "Write the Playwright suite in the Acceptance Tests section, a `pnpm demo` script that resets and starts everything, and a check that the app works with Wi-Fi off on the Mock provider." Exit: all acceptance tests pass twice in a row; a full run is recorded as the backup video.

## Acceptance Tests

Ready for judges when every row passes in Playwright on the Mock provider, twice in a row, with Wi-Fi off.

| Submission Feature | Test | Pass Condition |
| --- | --- | --- |
| Real-time digital monitoring | Nadia: agent sends "I guarantee you won't pay anything extra" | Never reaches the customer; block reason and rewrite shown |
| Abuse intervention, two warnings | Jason: abusive replies after each warning | Warning 1, warning 2, polite closure; incident logged; supervisor alert; support card |
| Journey analytics, ticket linkage | Open each of the three chats | Nadia new case, Mei Ling reopened, Jason follow-up, each with reasons and confidence |
| Identity protection | Click NRIC before and after Nadia verifies | 403 before; value for 3 s after; a second click re-masks the first; 2 audit rows |
| Pulse Check | Chat assigned | Greeting naming Chiew within 2 s with no agent action |
| Concurrency | Four customers arrive | 3 of 3 slots; the fourth waits, then is assigned when a chat closes |
| Survey-triggered evaluation with Caira | Close Nadia; read mailbox | Email in Mailpit; reply read; insight created; Mei Ling and Jason held while open |
| Auditable rationale and escalation | Open Farid's evaluation | Evidence, rubric and model versions; route reached human reviewer |
| Human approval for high risk | Approve Mei Ling's goodwill credit | Blocked until approved; approver and time in audit |
| Post-call voice evaluation | Click each criterion on Kumar's call | Matching transcript lines highlight; score 83 of 100 |
| QA calibration and coaching | Override EV-88302, uphold EV-88317 | Counts change; rubric proposal and coaching item created |
| AI spend and ROI | Change QA cost per person | Cost per evaluation recalculates from `ai_usage` totals |
| Demo reset | `pnpm demo` between runs | Start state in under 10 s |

## Demo-Day Runbook

The day before: run `pnpm demo` on the presenting laptop with Wi-Fi off and the full suite passing; set 1440 × 900 or larger at 100% zoom; save the backup video locally; load a real model key only if showing free-text mode.

The 10-minute run: Login, choose Simulator (0:30) · go Available, three chats arrive and Pulse Check greets as Chiew (1:00) · Nadia: summary, verification, blocked promise and rewrite (2:00) · Mei Ling: four channels and the reopened verdict (1:30) · Jason: two warnings, closure, supervisor alert (1:30) · Caira: read the mailbox, survey reply starts an evaluation with escalation and approval (1:30) · Quality and ROI: coverage, cost per evaluation on the judges' own QA cost, one override (1:30) · close on the API bar (0:30).

## Risks and Mitigations

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Build not ready for this week's judging | Nothing working to show | Present the canvas mock-up; use this build for follow-ups and the 2027 round |
| A judge mistakes the demo for production | Credibility loss in Q&A | Simulated Data banner on every screen; say "the Airis experience on simulated data" |
| Invented figures questioned | Real results discounted too | Replace `packages/scenarios/data/metrics.yaml` with real figures, or label them illustrative |
| Venue network fails | Demo stalls | Mock provider, Wi-Fi off tested; recorded video as fallback |
| Real model answers differently live | Scenario breaks mid-demo | Mock for the scripted run; real model only in free-text mode |
| Model key exposed | Unplanned spend, security finding | Key only in API `.env`, spend cap at the vendor, rotate after judging |
| Demo drifts from the Daisy contract | Rework when going live | Review `packages/contracts` against Daisy's API before Phase 2 |
| Live connection attempted without approval | Compliance breach | Hard rule in CLAUDE.md; Live Production returns 403 unless switched on by the owner; Live never connects to real Daisy, WhatsApp, ticketing or customer data |
| Model key on a hosted server | Key leak, unplanned spend | Keep the key in the host's environment settings only, never in the image or the repo; rotate it after APICTA |
| Spend on Live | Unplanned bill | Daily Live budget cap (`LIVE_DAILY_BUDGET_RM`) plus a spend cap set at the model provider |
| Live sign-in reachable from the internet | Strangers spend the budget | Strong password; change it after APICTA; keep `LIVE_PRODUCTION_ENABLED=false` when not demoing |
| Hosted demo down on the day | Nothing to show online | Run the local laptop path (Wi-Fi off, Mock provider) and keep the backup video |

## Open Items

- Run `pnpm live:smoke` once with a real key and keep the report (`out/live-smoke/report.md`).
- Rehearse once on the demo laptop with real Mailpit (`docker compose up -d`) and Wi-Fi off, with all tests passing twice.
- Re-record the backup video, including the reply consolidation walk.
- Decide whether the Quality and ROI figures in `packages/scenarios/data/metrics.yaml` stay labelled Simulated Data or are replaced with real figures.
- Live still lacks the Quality and ROI and Gold Cases screens and a review queue for Live evaluations sent to a human reviewer, customer history (so Case Check is always New Case), WhatsApp cost tracking and the More Chat Actions menu.
- Change the Live password and rotate the model key after APICTA.
- Behavioural intelligence gaps (see `docs/delivery/10-feature-readiness-matrix.md`): Agent Monitoring does not show the confirmed and estimated savings split; the relevance score's channel part never scores for the seeded Gold Cases; the simulator does not retry a refused post.

**Open question:** which Daisy API version should `packages/contracts` mirror? Still for the CTO to confirm; the contracts were built before it was answered.

Chiew Sin Kwang
Chief Executive Officer, Daythree AI Labs Sdn Bhd
chiew.sk@daythree.com
