# 3. Solution Architecture

Daisy and Airis: Real-Time Behavioral Intelligence. Simulated data only.

## 3.1 Boundary and Isolation

The demonstration runs on **dairis**, the Airis-in-Daisy platform: a real API, a real database, a
real event bus and real AI provider adapters, with synthetic customers. It is not a mock-up: every
screen reads the API, and every figure on screen is computed by the API from stored messages,
focus signals and audit rows.

The brief asks for the work to be built on the actual platforms. The project's rules forbid any
connection to live Daisy, Meta WhatsApp, the ticketing system or real customer data, and say that
production environments must not be changed without authorization. So the work lives in this
isolated environment, and the production Daisy and Airis repositories are untouched. Section 3.7
lists what a move to production changes (adapters, not screens or rules).

| Role | In The Brief | In This Platform |
| --- | --- | --- |
| Interaction and behavioural event platform | Daisy | Chats, routing, channel receive and send, the Workbench, focus signal collection, waiting state, the event stream (`apps/api/src/chats`, `routes/chats.ts`, `routes/activity.ts`, `apps/web`) |
| Intelligence and intervention engine | Airis | Effort to Resolution, struggle detection, pacing figures, response validation, message optimization, Gold Case relevance and assistance, Next Step (`apps/api/src/activity`, `airis`, `replies`, `gold`, `ai`) |
| Customer channel gateway | Meta WhatsApp, Live Chat widget, mail server | The chat simulator (`apps/simulator`) posting in each channel's webhook shape, and Mailpit for survey email |
| Ticketing system | Ticketing | Simulated tickets in the database |

## 3.2 Components

```mermaid
flowchart TB
  subgraph web["Web App · React + Vite · :5173"]
    wb["Agent Workbench<br/>composer, pending party, validation, advice, assistance"]
    mon["Agent Monitoring<br/>Effort to Resolution, struggle, cooldown effectiveness"]
    dcc["Demo Control Center<br/>scenario sets, customer view, event stream"]
    set["Settings<br/>pacing, validation, optimization, rates, activity"]
    col["Focus collector<br/>visibility, window focus, input, heartbeat"]
  end
  subgraph api["Airis API · Fastify · :4000"]
    daisy["Daisy layer<br/>channel receive, chats, send path, waiting state, focus signals"]
    airis["Airis layer<br/>effort, struggle, pacing, validation, optimization, Gold Cases"]
    gov["Governance<br/>correlation ids, audit, AI usage, RBAC, settings history, latency"]
    bus["Event bus · SSE"]
  end
  sim["Chat Simulator · :4100<br/>synthetic customers on WhatsApp, Live Chat and Email"]
  db[("SQLite<br/>append-only audit_events, ai_usage, reply_interventions")]
  ai["AI provider<br/>Mock offline by default · OpenAI · Anthropic"]
  mail["Mailpit"]
  col -->|"POST /v1/activity/signals"| daisy
  wb <-->|REST| daisy
  mon -->|REST| airis
  dcc -->|REST| api
  set -->|REST| gov
  bus -->|"GET /v1/events"| web
  sim -->|"channel webhooks"| daisy
  daisy --> airis
  airis --> ai
  daisy --> db
  airis --> db
  gov --> db
  api <--> mail
```

The web app calls only the Airis API. It holds no business rule: cooldowns, burst windows,
validation verdicts, advice, savings, effort and struggle all come from API responses.

## 3.3 Request Paths

**Customer message (all three channels).** The simulator posts a WhatsApp webhook, a Live Chat
webhook or an inbound email, with its private key in `x-simulator-key` (where the real WhatsApp
Cloud API or mail gateway would sign its webhook). No person's session can post one. All three go
through one receive path
(`apps/api/src/chats/receive.ts`): store the message, update the burst (Live Chat and WhatsApp),
end a waiting state that the message answers, let Airis read the message (mood, inquiries,
Next Step), publish `chat.message_received`, and write the audit row.

**Agent reply.** `POST /v1/chats/{id}/messages` runs, in order:

1. Cooldown (5.3): refused while the per-conversation pause runs, unless the draft is an essential
   message (bypass) or the agent gives an override reason.
2. Burst guard (5.5): warned once while the customer is still typing a burst.
3. Response validation (5.6): rule checks always, model checks when a real provider is on; the
   configured governance turns each finding into guidance, a warning or a hard stop.
4. Message optimization (5.7): advice on fragmented or unnecessary replies, never a hidden hold;
   the agent chooses, and every draft, recommendation and final message is retained.
5. Delivery: the message is stored and sent on the chat's channel, the cooldown starts, pending
   party detection runs (5.4), the event is published and the audit row written.

Every refusal is a typed 409 body from `packages/contracts`, so the screen shows the API's own
reason and the choices the API allows.

**Behavioural signals.** The Workbench's collector posts focus signals (chat selected, app
visible or hidden, window focus, input, compose start and end, heartbeat) in batches. The API
stores them in `focus_signals`, derives focus sessions, and joins them with messages, waiting
states and audit rows to compute Effort to Resolution, struggle and cooldown effectiveness.
Observed focus is kept apart from confirmed activity (an audited action, a sent message).

## 3.4 Event Model

Every server event is a member of the `Event` discriminated union in `packages/contracts` and is
validated before it is published on the bus. The web app refetches on the events it cares about;
the Demo Control Center also polls its event list every 1.5 s so a dropped stream never hides an
event. See `08-database-and-event-schema.md`.

## 3.5 Governance Cross-Cuts

| Concern | Mechanism |
| --- | --- |
| Correlation | Every request carries a correlation id (`x-correlation-id`, generated when absent), stored on its audit rows and AI usage rows |
| Behavioural audit | `audit_events` is append-only (database triggers refuse UPDATE and early DELETE) |
| AI decision log | `chat.response_validated`, `airis.assist_offered`, advice rows in `reply_interventions`; each with rule version, provider, model and prompt version |
| Prompt and model versions | `ai_usage.prompt_version` (hash of the prompt template) and model per call |
| Human approval | Substantive AI rewrites need the agent's choice, recorded with who and when |
| RBAC | Permissions on staff: `settings.manage`, `monitoring.view_team`, `demo.control`, Gold Case permissions |
| Configuration | Settings stored in the database, each change audited with before and after, listed in settings history |
| Privacy | Masked fields leave the API only through the reveal route; audit payloads never hold typed drafts beyond short evidence snippets |
| Latency and cost | Per-route latency, per-task AI latency, tokens and cost in `ai_usage` |

## 3.6 Offline and Failure Behaviour

- The Mock provider needs no network; every rule check, effort figure, struggle signal and
  cooldown works offline. Criteria only a model can judge are reported as not assessed, never as
  passed.
- A real provider failure falls back as configured and is recorded in `ai_usage`; the send path
  never fabricates a model verdict.
- Live Production stays disabled (`LIVE_PRODUCTION_ENABLED=false`) until approved.

## 3.7 Path to Production

| Here | In Production | Change |
| --- | --- | --- |
| Chat simulator webhooks | Meta WhatsApp Cloud API, Daisy Live Chat, mail gateway | Channel adapters behind the same receive path |
| Focus collector in the demo web app | Daisy agent desktop | Same signal contract (`PostActivitySignals`) |
| SQLite | Daisy's database | Drizzle schema, same tables |
| Mock or model provider | Airis model gateway | Provider adapter |
| Simulated tickets | Ticketing system | Ticket adapter |

Screens, contracts, rules and audit stay the same.
