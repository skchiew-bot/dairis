# Channels Architecture Review

Reviewed 10 Dec 2026 on branch `platform/channels`. Read-only review of `docs/channels.md`, the architecture section of `docs/BUILD_PLAN.md`, `CLAUDE.md`, the channel block and WhatsApp definitions in `packages/contracts/src/index.ts`, `apps/api/src/routes/webhook.ts`, `apps/api/src/airis/engine.ts`, `apps/api/src/chats/{assign,views,keepWarm}.ts`, `apps/api/src/airis/messages.ts` and `packages/db/src/schema.ts`. No code was changed. This is an engineering review, not legal advice; the PDPA points need confirming with counsel.

## Summary

The direction is right: one normalised message, accounts as configuration, replies through the same account, secrets by reference. The design is sound for the inbound happy path. It is thin on everything that makes a real platform survive: authenticated and replay-safe intake, durable queues, outbound delivery, identity, and compliance. The current webhook is a demo endpoint (no authentication, synchronous model calls inside the request, no outbound at all) and must not be exposed to a real provider as it stands.

Verdict by priority:

| Priority | Item | Why |
| --- | --- | --- |
| P0 | Webhook authentication and account resolution | Anyone who finds the URL can inject messages, create customers and burn model spend |
| P0 | Durable inbox before processing, and an outbox for replies | Today a crash or a slow model call loses or double-processes a message; nothing is ever sent out |
| P0 | Idempotency scoped to account | Message ids are global primary keys; a duplicate can also leak another chat's id |
| P0 | Customer identity across channels | Phone match by raw digits; one open chat per customer across every channel |
| P0 | Outbound design (status, window, templates, retry) | Not started, and it changes the message table |
| P1 | PDPA, PII and consent | Real customers make the fictional-data safeguards disappear |
| P1 | Rate limits and AI cost protection | Each inbound message triggers model calls |
| P1 | Single-process locks and SQLite | Fine for a pilot, but write the limit down now |
| P2 | Audit hardening, retention | Needed before a real go-live |

## 1. Gaps And Risks In The Design

### 1.1 Idempotency And Duplicate Delivery

What the code does: `webhook.ts` treats `messages.id` as the provider's message id and drops a repeat if a row with that id exists (lines 29 to 34).

Problems:

- **Global key.** `messages.id` is the primary key for every message, so an id from account A can collide with an id from account B, or with a local `msg-<uuid>`. A collision silently drops a genuine message.
- **Information leak.** The duplicate path returns the existing `chatId` and `assignedTo` to whoever posted the id. With no authentication, that reveals chat ids.
- **Not atomic.** The message is inserted, then `ctx.engine.onCustomerMessage` runs (it makes an AI call for abuse detection). If the engine throws, the provider receives a 500 and retries. The retry hits the duplicate branch and returns success, so Airis never processes that message. This is a real lost-processing bug on any retry.
- **Slow acknowledgement.** The route awaits the engine, so the HTTP reply waits on a model call. Providers time out (Meta in a few seconds) and retry, which creates the duplicates above.

Needed:

- Separate the primary key from the provider id. Add `messages.external_id`, `messages.account_id` and a unique index on `(account_id, external_id)`.
- Keep an `inbound_events` table (the inbox) with a unique key `(account_id, external_id)` held for at least the longest provider retry window. Meta can retry for days, so keep 14 days minimum.
- Never return internal ids to the caller. Providers need only `200`.
- Make store plus assign one database transaction, and run Airis after commit from a worker (section 3).

### 1.2 Ordering

- `messages.sentAt` is set to server `now` (webhook.ts line 36). Providers do not deliver in order and retries arrive late, so display order and the "customer replied after agent" logic (`waiting.ts`, `computeWait`) can be wrong.
- Store both `provider_ts` (what the provider says) and `received_at`. Order the transcript by `provider_ts` with `received_at` as tie-break, and keep the wait calculations on `received_at` so a late retry does not reset an SLA.
- Per-chat processing is serialised by the in-memory `lock()` in `engine.ts`. That preserves order inside one process only (see 1.8).
- Email arrives in batches from polling; sort within a batch by date header, then by UID.

### 1.3 Retries And Dead Letters

There is no failure path. Needed: an `inbound_events` row per received payload with `status` (`received`, `processing`, `processed`, `failed`, `dead`), `attempts`, `next_attempt_at`, `last_error` and the raw payload (retention-limited and encrypted, see 1.6). A worker retries with exponential backoff and jitter, moves a row to `dead` after N attempts, and an administrator screen lists dead rows with a Replay button that writes an audit event. A dead message must also raise a visible alert, because it is a customer who has written and nobody has seen it.

### 1.4 Signature Verification And Replay Protection

- Today `POST /v1/channels/whatsapp/webhook` accepts any JSON that parses. That was acceptable for a simulator on localhost and is not acceptable once a provider can reach it.
- Resolve the account from the URL (`/v1/channels/:accountId/webhook`) and verify with that account's secret only. Also check the identifier inside the payload (for Meta, the `phone_number_id`) matches the account's `address`, otherwise one account's valid signature can carry another account's traffic.
- Meta signs the raw body with HMAC-SHA256 using the app secret (`X-Hub-Signature-256`). Fastify parses JSON before the route runs, so the raw bytes are gone. Add a raw-body capture (a custom content-type parser that keeps the `Buffer`) before any adapter can verify. Compare with `timingSafeEqual`.
- Meta also needs the GET verification handshake (`hub.challenge`) per account.
- Replay: Meta's signature does not cover a timestamp, so replay protection is the inbox dedupe in 1.1 plus a freshness check on `provider_ts` where the provider supplies one (reject older than the retry window and far-future values). For providers that sign a timestamp, enforce a 5 minute skew.
- Make signature checking mandatory in the framework: an adapter that does not implement `verify` cannot be enabled. The simulator adapter verifies a shared header secret so the test path matches the real path.

### 1.5 Rate Limits And Back-Pressure

- No rate limiting exists (`app.ts` registers only CORS). Add `@fastify/rate-limit` keyed by account and by source IP on public endpoints.
- For providers that retry on non-200 (Meta), shedding load by returning 429 causes more traffic. Accept and persist to the inbox, then shed at the worker: cap queue depth, slow the worker, and alert.
- Cost protection is the sharper risk. Each customer message triggers `analyse` and `abuse_detect` model calls. A flood from one sender is a spend attack. Add per-sender and per-chat caps (for example, messages per minute, model calls per chat per hour) and a per-account daily AI budget that degrades to rules-only checks.
- Outbound limits are covered in section 2.

### 1.6 Multi-Account And Multi-Tenant Isolation

The design says "several of each channel" but nothing in the schema carries the account. Specific problems:

- `chats` has no `account_id` or `channel`. `views.ts` line 86 hard-codes `channel: "whatsapp"` in the summary.
- `openChatOf(db, customerId)` (views.ts line 175) returns the newest open chat for the customer on any channel. A customer who writes by email and then WhatsApp would be merged into one chat and the reply would leave through whichever account the code picks. Key the open conversation by `(customer, account, thread)`.
- `assign.ts` routes by world only (`agentLoads(db, world)`); the account's `queue` field is never used, so queues are decorative. `chooseAgent` has no queue or skill input.
- `recordServiceMessage` finds the WhatsApp number from the scenario queue (`numberOfQueue`), not from the account. Cost and the 1,000 free messages per number must be keyed by account.
- Decide tenancy now. If Daythree AI Labs will host several client companies in one deployment, every table needs `tenant_id` and every query a tenant filter, and that is hard to retrofit. My recommendation is one deployment per client for the first year (state that explicitly), with `account_id` as the isolation unit inside it and agents permitted per queue or account. Do not let `world` (telco or ewallet) stand in for tenancy; it is a demo switch.

### 1.7 Customer Identity Across Channels

- The match is `digits(c.phoneFull) === from` over every customer loaded into memory on each request (webhook.ts lines 16 and 23). It does not normalise `+60`, `60`, `0` prefixes, is O(customers), and has no unique index.
- Introduce a `customer_identities` table: `customer_id`, `kind` (`phone_e164`, `email`, `handle`, `app_user`), `value_norm_hash` (HMAC for lookup), `value_enc`, `assurance` (`unverified`, `channel_proven`, `verified`), `first_seen_account_id`, `verified_at`. Normalise phones with libphonenumber to E.164 and emails to lower case.
- **Never auto-merge on address alone.** One person on WhatsApp plus email becomes two identities attached to one customer only after a verification step (Airis already has the three-token identity check), or after an authenticated source such as the app SDK. Until then they are two provisional contacts with a "possible match" hint for the agent.
- Trust differs by channel and the platform should record it as `assurance`: app-authenticated (high), WhatsApp number (medium, SIM-swap risk), email From header (low, trivially spoofed), web form (lowest). Reveal of masked fields and account actions must demand verification regardless, and email must never be treated as proof of identity.
- Unknown senders: I agree with creating a record instead of returning 404, but create a lightweight `contact` (unverified, no NRIC or account fields) and promote it to a customer on verification. The `customers` table has `nameFull`, `nricFull`, `phoneFull`, `account` as `notNull`, which cannot hold an unknown sender; make them nullable or use a separate contacts table. Keep the demo rule (404 for unknown) as an account policy `unknownSender: "reject" | "create"`.

### 1.8 Concurrency And Single-Process Limits

- `engine.ts` `lock()` is a promise chain in a `Map`. It orders work inside one Node process only. The SSE `bus` and the scheduler are also in-process. Two API instances would interleave on one chat.
- SQLite with better-sqlite3 is a fine pilot store. Write down the constraint: one API process, WAL mode, `busy_timeout`. Decide before the schema grows whether production is Postgres (Drizzle supports it, but `ddl.ts` is hand-written SQLite DDL with triggers). If the answer is Postgres, a worker queue and advisory locks replace `lock()`; making the inbox and outbox tables now is the step that keeps that move cheap.

### 1.9 A Defect That Real Senders Will Hit First

The webhook creates new chats with `scenarioId: "adhoc"` when no scenario matches the customer (line 49). `engine.customerMessage` begins with `const sc = chat && scenarioOf(this.ctx, chat); if (!chat || !sc ...) return;` and `scenarioOf` resolves through `findScenario`, which looks only in scripted chats and Live personas. Unless a Live scenario matches, a real customer's chat will return early: no reply counting, no abuse detection, no Airis. Confirm with a test, then give the engine a "no script" mode (rules and model checks without scripted steps). This belongs in step 1 of the plan below.

### 1.10 PII, Consent And PDPA

Points to confirm with counsel; the PDPA 2010 as amended in 2024 is the frame.

- **Notice and choice.** Web forms and first-contact messages need a privacy notice and a recorded purpose. Store `consent` records: what, when, which channel, which version of the notice.
- **Marketing and template messages.** WhatsApp business-initiated messages need explicit opt-in. Store per-identity, per-purpose opt-in and opt-out, and honour STOP keywords on every channel.
- **Data at rest.** `customers` stores `nameFull`, `nricFull`, `phoneFull`, `passportFull` in plain columns; the reveal route masks display only. For real data, encrypt these fields (envelope encryption with a key from the secret manager) and use a blind index for lookup. Message text and attachments contain PII too: define retention per channel, a deletion path (access and correction requests), and exclude raw payloads from logs.
- **Cross-border.** Model calls go to OpenAI or Anthropic and providers sit outside Malaysia. Record where each processor is, keep the transfer basis documented, and offer the local GPU farm route for sensitive accounts (the `gpu-farm` design already exists).
- **Breach handling.** The 2024 amendments introduce mandatory breach notification and a data protection officer requirement. The platform needs an incident record, an alert path and an access log good enough to scope a breach (who read which customer, when).
- **Minimisation.** Do not keep raw webhook payloads longer than the replay window; do not put message text or addresses in logs or in audit payloads (the current audit stores masked last-4 phone digits, which is good practice to keep).

### 1.11 Secrets

`secretRef` is the right shape. Weaknesses:

- `.env` needs a restart to rotate and has no per-secret access trail. Fine for development; for real accounts define a `SecretResolver` interface (env today, a vault later) so adapters never read `process.env` directly.
- Support two active versions per ref so a signing secret can rotate without dropping traffic.
- The settings screen shows only the ref name and "present or missing", never the value. Every change to an account, and every secret resolution failure, writes an audit event. Add a "test connection" action per account.
- Email: Microsoft 365 and Google Workspace mailboxes have retired basic IMAP passwords in favour of OAuth. The `mailbox` block has host and port only; the secret must hold an OAuth refresh token and the adapter must refresh it. Prefer the Graph or Gmail API for those two over raw IMAP.

### 1.12 Audit

`writeAudit` per message is good. Add: account create, change, enable and disable, with before and after (excluding secrets); secret resolution failures; dead-letter replays; manual identity merges; and outbound sends with the agent who triggered them. Consider a hash chain on `audit_events` and a retention rule before go-live.

## 2. The Outbound Side

Today there is no outbound. `postMessage` (`airis/messages.ts`) inserts a row and publishes an event; the simulator watches the event stream. All outbound text already passes through that one function (agent via `engine.postAgent`, Airis messages, `keepWarm.ts`, `airis/reminders.ts`), which makes it the right single place to hook an outbox.

### 2.1 What Must Be True

1. **A send is a request, not a fact.** The message row is created as `queued` in the same transaction as an `outbox` row. A sender worker delivers it. The transcript shows the real state.
2. **Message states** form a forward-only machine: `queued`, `sending`, `sent`, `delivered`, `read`, `failed`, plus `unknown` (a timeout where the provider may have accepted it). Status callbacks can arrive before the send call returns and out of order; apply a status only if it advances the state.
3. **Idempotent sends.** Use our message id as the idempotency key where the provider supports one. Where it does not (WhatsApp Cloud), a timeout is ambiguous: mark `unknown`, reconcile from the status webhook, and do not blind-retry within a short window.
4. **Failures reach the agent.** Show "Not delivered" with the reason and actions: Retry, Send As Template, Switch Channel. The engine today assumes delivery (`recordServiceMessage` writes a charged row on insert); record cost on `sent` or `delivered` instead.
5. **Retry policy by error class.** Transient (HTTP 429, 5xx, network): backoff with jitter, capped attempts. Permanent (invalid number, blocked, outside window, template rejected): fail at once. Repeated transient failures open a circuit breaker on the account and raise an alert.
6. **Per-account sending limits.** A token bucket per account for provider throughput; a daily cap for email (and an hourly cap to protect reputation); respect WhatsApp messaging tier and quality rating (a poor quality rating can lower a number's limits). Queue over the limit; do not drop.
7. **Cost.** The `wa_service_messages` model assumes a free allowance of 1,000 per number per month. Meta moved WhatsApp billing from conversation-based to per-message pricing in 2025; check the current price book before any figure built on the old model is shown to a client.

### 2.2 WhatsApp Specifics

- **24-hour window.** Free-form messages are allowed only within 24 hours of the customer's last inbound message. Store `chats.window_expires_at`, update it on each inbound, and show a countdown in the workbench.
- **Outside the window,** only an approved template can be sent. Need a `message_templates` table per account (name, language, category, body, variables, approval status, last synced), a template picker for agents, and an adapter call `listTemplates` to sync approvals.
- **Airis's own messages break the rule.** `keepWarmFollowUp`, the reminder messages in `reminders.ts` and the auto-close notice are sent on timers and may fall outside the window. The scheduler must ask the adapter `canSendFreeform` first; if not allowed, use an approved reminder template or skip and log it. Otherwise these messages will fail in production while passing every current test.
- **Opt-in** must be recorded before any business-initiated template.
- Messenger and Instagram DMs have a similar 24-hour rule, plus a limited human-agent extension.

### 2.3 Email Specifics

- Generate our own `Message-ID` on the account's domain, set `In-Reply-To` and `References` from the stored inbound headers, keep the subject with `Re:`. Fallback threading when headers are lost: a case token in the subject or an `X-` header, then subject plus participants.
- The sender must be the account mailbox; align SPF, DKIM and DMARC for the domain or replies land in spam.
- **Loop prevention.** Drop inbound mail with `Auto-Submitted` other than `no`, `Precedence: bulk` or `list`, a `List-Id`, or a mailer-daemon sender; mark Airis auto-replies `Auto-Submitted: auto-replied`. Without this, two auto-responders can loop and flood a mailbox.
- Handle bounces (DSN) as `failed` with a suppression list; strip quoted history before the text reaches Airis; sanitise HTML; limit attachment size and scan attachments.
- Mailbox read is pull-based: keep a cursor (`UIDVALIDITY` plus last UID) per account in a `channel_cursors` table. This is why the adapter interface needs `poll`, not only a webhook entry.

### 2.4 Web Form And Live Chat Replies

A form has no reply channel of its own. It must collect a reply route (email or a WhatsApp number with consent) and the reply leaves through that account, or the agent replies inside a customer portal link. Live chat replies go over the open socket; if the customer has left, store the message and offer email fallback.

## 3. How The Code Needs To Change

Recommended order. Each step ends with `pnpm typecheck` and `pnpm test` green, and the demo unchanged.

### Step 0: Pin Current Behaviour

Before moving anything, add a characterisation test file `apps/api/src/webhook.characterise.test.ts` that records the current response bodies, HTTP statuses and `audit_events` rows (action names `webhook.message_received` and `webhook.unknown_customer`, actor `channel:whatsapp`, payload keys) for: a known customer, a repeat message, an unknown number, a multi-message batch and a queued chat (keep-warm). Those assertions are the safety net for the extraction; they stay forever.

### Step 1: Contracts First (`packages/contracts/src/index.ts`)

Per `CLAUDE.md`, contracts come first.

- Unify `Channel` (line 11, includes `voice`, `facebook`, `self_service`) and `ChannelAccountType` (line 1993); two enums for the same idea will drift. One `Channel` enum covering all planned types.
- Replace `WhatsAppProvider` with a generic `provider: string` per account type, and make `ChannelAccount` a discriminated union on `type` with a typed `config` per provider (keep the existing `superRefine` rules as per-variant requirements).
- Extend `InboundMessage` with: `kind` (`text`, `media`, `location`, `interactive_reply`, `reaction`, `system`), `providerTimestamp`, `sender.kind` (`phone_e164`, `email`, `handle`, `app_user`), `sender.assurance`, `conversationKey` (provider thread id), `subject` for email, `attachments[].ref` and `sha256`, and an optional `rawRef`.
- Add `OutboundMessage`, `DeliveryStatusEvent`, `SendResult`, `ChannelCapabilities` and a `MessageStatus` enum.
- Add `policy` on the account: `unknownSender`, `defaultQueue`, `aiBudget`, `retention`.
- Add `"bot"` and `"system"` to the message sender enum now; the flow builder will need a non-human, non-Airis sender and `schema.ts` currently allows only `customer`, `agent`, `airis`.

### Step 2: Schema (`packages/db/src/schema.ts` and `ddl.ts`, both, per the rule)

- New tables: `channel_accounts`, `customer_identities`, `inbound_events` (inbox), `outbox`, `message_templates`, `channel_cursors`, `consents`.
- `messages`: add `account_id`, `channel`, `direction`, `external_id`, `status`, `status_at`, `error_code`, `provider_ts`; unique index `(account_id, external_id)`; keep `id` as the local key. Backfill existing customer messages with `external_id = id`.
- `chats`: add `account_id`, `channel`, `thread_key`, `window_expires_at`; backfill with the seeded simulator account.
- Seed a `wa-sim` account (provider `simulator`, policy `unknownSender: "reject"`) in the seed so the demo and tests have an account from the first run. The db test that checks `schema.ts` against `ddl.ts` must keep passing.

### Step 3: Extract `ingest` (`apps/api/src/channels/ingest.ts`)

Move lines 22 to 71 of `webhook.ts` verbatim into `ingest(ctx, msg: InboundMessage, account): Promise<IngestResult>`. Keep the same order of operations, the same audit rows and the same messages. Split out helpers into existing homes:

- `findCustomerByAddress` (replace the full-table `find`, keep the digits fallback for `simulator`).
- `openChat(ctx, customer, account)` in `chats/open.ts`, taking the chat-id allocation and scenario lookup at lines 39 to 52 (including the `taken` loop and `emotion` read) unchanged.
- `storeInbound`, then `tryAssign`, `ctx.engine.onCustomerMessage`, `keepWarmOnQueue` as today.

`IngestResult` is a union: `{status:"accepted", chatId, assignedTo}`, `{status:"duplicate", ...}`, `{status:"unknown_sender"}`. `webhook.ts` becomes: parse with `WhatsAppWebhook`, map each message to an `InboundMessage` (`simulatorAdapter.parse`), call `ingest`, and rebuild exactly the current `WebhookResponse` and the 404 on all-unknown. The route path stays `/v1/channels/whatsapp/webhook` and maps to account `wa-sim`; the simulator (`apps/simulator/src/simulator.ts`, five `fetch` calls) and the 23 acceptance tests do not change. Only after this passes, add the new route `/v1/channels/:accountId/webhook`.

### Step 4: Inbox, Worker And Transaction

- `channels/inbox.ts`: persist the raw event, return 200 immediately, process from a worker (`channels/worker.ts`) that calls `ingest`. Wrap store, assign and identity linking in `ctx.db.transaction`; call the engine after commit.
- For the simulator account keep a synchronous mode (`await processNow`) so tests that expect the chat to exist when the POST returns still pass. This is the key to not breaking the suite: asynchrony is per account, and the demo account stays synchronous.
- Fix section 1.9: add the no-script path in `engine.customerMessage`.

### Step 5: Security Layer

`channels/verify.ts` with raw-body capture registered in `app.ts`, `@fastify/rate-limit`, a `SecretResolver` in `channels/secrets.ts`, and the account-from-path resolution. Add a flag `LIVE_CHANNELS_ENABLED=false` mirroring `LIVE_PRODUCTION_ENABLED`; non-simulator adapters refuse to start while it is false.

### Step 6: Outbound

- `channels/outbox.ts` and `channels/sender.ts`; hook the enqueue into `postMessage` (`airis/messages.ts`), because every agent, Airis, keep-warm and reminder message passes through it. For `wa-sim` the "send" is the existing event publish, so nothing visible changes.
- Update `recordServiceMessage` (`replies/history.ts`) to use the account instead of `numberOfQueue`, and move it to the `sent` transition.
- Add the window check in `chats/keepWarm.ts` (`keepWarmFollowUp`) and `airis/reminders.ts`.
- `views.ts`: replace `channel: "whatsapp"` (line 86) with `chat.channel`, add `status` to message views and the `window` countdown to `ChatDetail`. Change `openChatOf` to take the account.

### Step 7: Routing

`chats/assign.ts`: pass the account's queue into `agentLoads` and `chooseAgent`; add per-channel slot weights (an email case should not consume a full chat slot). Add queue membership to `agents`.

### Step 8: Adapters

Simulator (wraps step 3), `meta_cloud` (the first real one, with Meta's sandbox test number only), `email` (Mailpit first, since it is already in `docker-compose.yml`), `web_form`, `live_chat`, then `ada` when its documentation arrives. Then the settings screen with audit.

### Step 9: Flow Builder Hook

`ingest` ends by calling `route(conversation)`. Today that is `tryAssign` plus the engine. The flow runtime later replaces it: flow steps (self-service, AI routing, KYC) run first, can own the conversation as sender `bot`, and hand off to a queue. Do not let the engine and the flow runtime both call `onCustomerMessage`; give a conversation a single "owner" field (`bot`, `airis`, `agent`).

### Where I Disagree With The Existing Decisions

1. **Web forms "create the chat".** A form is an asynchronous case, not a live chat. The chat model has slots, `pulse` and `warm` sections and keep-warm messages, all built for a live conversation. Create a case or ticket (the `tickets` table and `caseAction` already exist) in a form-case queue with its own SLA, with no slot consumed. I agree with "no email step".
2. **"Reply leaves through the same account" as an invariant.** Keep it as the default. The agent needs an explicit, audited way to switch channel when WhatsApp fails or the window is closed (for example WhatsApp to SMS or email). Otherwise the platform strands customers.
3. **A WhatsApp-only provider enum.** Email also has providers (IMAP, Microsoft Graph, Gmail API, SES), as will SMS and voice. Make provider a general concept.
4. **`secretRef` into `.env` as the long-term answer.** Acceptable for development only (see 1.11).
5. **Build order.** Security, inbox and outbox must come before the Meta adapter, not after outbound. The "settings screen" can follow the adapters.
6. **`CLAUDE.md` rule.** The hard rule forbids real connections and all scenario validation assumes fictional NRICs and phone blocks. Do not simply relax it. Amend it explicitly: real channels only on a separate database and deployment, never in the APICTA demo database; only accounts flagged `live: true`; `LIVE_CHANNELS_ENABLED` default false. Mixing real and fictional customers in one database defeats the safeguards the demo relies on.
7. **Single enum, single customer row.** A customer record that doubles as identity, profile and contact point will not hold up (1.7); separating identities from customers is cheaper now than later.

## 4. Generic Framework Or Hand-Written Adapters

Recommendation: a hybrid. Build a small typed adapter interface and a registry (hand-written adapters for WhatsApp, email, voice and the app SDK, where the protocol has real behaviour: windows, templates, threading, media). Add one built-in **generic webhook connector** that is pure configuration for the long tail. Do not build a visual mapping tool first.

Why not config only: WhatsApp templates and windows, email threading and bounces, and voice call state are behaviour, not field mapping; a configuration language grows into a poor programming language. Why not hand-written only: every new platform becomes a code change and a release, which defeats "connect to any outside platform".

The generic connector, configured per account: how to verify (HMAC header, shared token, or none-with-IP-allowlist), JSONata or JSONPath expressions mapping the payload to `InboundMessage` (sender, text, externalId, timestamp), and for outbound a URL, method, auth header from `secretRef`, and a body template. Guard rails: sandboxed mapping language (no `eval`), payload size limits, and outbound SSRF protection (block private and link-local ranges, allowlist hosts). Each adapter must pass a shared conformance test kit using recorded fixtures (verify accepts a good signature and rejects a bad or stale one, parse is pure, duplicate payloads give the same externalId).

### Proposed Interface

```ts
export interface ChannelCapabilities {
  inbound: "webhook" | "poll" | "both" | "none";
  outbound: boolean;
  media: Array<"image" | "audio" | "video" | "document" | "location">;
  templates: boolean;
  replyWindowHours?: number;          // 24 for WhatsApp, Messenger, Instagram
  deliveryStatus: boolean;
  threading: "none" | "headers" | "provider";
  maxTextLength: number;
  interactive?: Array<"buttons" | "list" | "carousel">;
}

export interface AdapterContext {
  account: ChannelAccount;
  secrets: SecretResolver;            // resolves account.secretRef, never logs values
  http: HttpClient;                   // SSRF-guarded, timeouts, no raw fetch
  now: () => Date;
}

export interface RawRequest {
  method: string; path: string;
  headers: Record<string, string>; query: Record<string, string>;
  rawBody: Buffer;                    // required for signatures
  ip: string;
}

export type VerifyResult = { ok: true } | { ok: false; status: 401 | 403; reason: string };

export type ProviderEvent =
  | { kind: "message"; message: InboundMessage }
  | { kind: "status"; status: DeliveryStatusEvent }
  | { kind: "ignored"; reason: string };

export type SendResult =
  | { kind: "accepted"; externalId: string }
  | { kind: "rejected"; permanent: boolean; code: string; message: string }
  | { kind: "unknown" };               // timeout: reconcile from status events

export interface ChannelAdapter<Cfg = unknown> {
  readonly provider: string;
  readonly type: Channel;
  readonly capabilities: ChannelCapabilities;
  readonly configSchema: z.ZodType<Cfg>;

  handshake?(ctx: AdapterContext, req: RawRequest): { status: number; body: string } | null;
  verify(ctx: AdapterContext, req: RawRequest): Promise<VerifyResult>;
  parse(ctx: AdapterContext, req: RawRequest): Promise<ProviderEvent[]>;   // pure, no database
  poll?(ctx: AdapterContext, cursor: string | null): Promise<{ events: ProviderEvent[]; cursor: string }>;

  send(ctx: AdapterContext, msg: OutboundMessage): Promise<SendResult>;
  canSendFreeform?(ctx: AdapterContext, conv: ConversationState): { ok: true } | { ok: false; reason: "window_closed"; templateRequired: boolean };
  listTemplates?(ctx: AdapterContext): Promise<TemplateInfo[]>;
  health?(ctx: AdapterContext): Promise<{ ok: boolean; detail?: string }>;
}
```

`parse` and `verify` take no database access, so adapters stay testable with fixtures. All state (dedupe, identity, chat) lives in `ingest`.

## 5. Missing From The Channel List

Ranked for a Malaysia and Singapore contact centre with telco and e-wallet clients:

| Priority | Channel | Notes |
| --- | --- | --- |
| High | Voice and telephony | `Channel` already lists `voice`, and the platform has NiCE CXone, Genesys and ElevenLabs voicebot work. Different model: call events, recordings, post-call transcripts (feeds AI QM), screen-pop and CTI, not message ingest. Treat as an event stream plus transcript ingest first. |
| High | In-app chat SDK | Core for e-wallet and telco apps. Identity arrives authenticated (signed token), so assurance is high. Share one web-messaging transport with `live_chat`: anonymous versus token-identified. |
| High | SMS | The fallback when the WhatsApp window is closed, and OTP-adjacent traffic. Needs sender-ID and local regulatory handling and per-message cost tracking. |
| High | Messenger and Instagram DMs | Same Meta app, same signature scheme and 24-hour rule as WhatsApp; cheapest social win and fits the Suara design. |
| Medium | Generic REST and webhook in and out | The generic connector of section 4. |
| Medium | CRM and ticketing syncs (Zendesk, Salesforce, ServiceNow) | Not channels. A second interface (`CaseSyncAdapter`) for two-way case sync, with a stated system of record and loop prevention. Zendesk is already in use in the collections desk. |
| Medium | Telegram | A trivial bot webhook; useful as a second real adapter to prove the interface is generic. |
| Medium | X and LinkedIn DMs, public comments | Public comment moderation differs from DM handling; connects to the social listening platform. |
| Low | WeChat, LINE | Only where a client has those customers; both have reply windows and templates. |
| Low | App-store reviews | Public, reply-only, one to many; model as a `review` kind with no conversation. |
| Low | RCS, Apple Messages for Business | Apple needs a messaging service provider; low Malaysian reach. |
| Skip | Google Business Messages | Discontinued in 2024. |

Also missing, and not a channel: proactive outbound notifications and campaigns (consent, templates, send windows) and WhatsApp interactive messages (buttons, lists, Flows). The text-only `InboundMessage` and `SendMessage` contracts cannot carry them.

## 6. Open Questions For The Owner

1. Is this one deployment per client, or one shared platform for many clients? It decides whether `tenant_id` goes into every table now.
2. Will real customer traffic run in a new database, separate from the APICTA demo? (Strongly recommended.)
3. Which two non-WhatsApp channels does the first paying client need? That sets the order after Meta and email.
4. Who owns the data protection officer role and breach notification path for the platform?
5. Can ADA's documentation be requested now (webhook format, signature, send API, status callbacks, template handling), so the interface is checked against a second real provider before it freezes?
