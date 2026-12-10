# 09 · Test Evidence

What was tested, how, and the results of the final run. The brief's rule applies: a feature counts as complete only when it runs
through the real API and leaves audit evidence. Most tests below check both: the response, and the `audit_events` (or `ai_usage`,
`reply_interventions`) rows it wrote.

## 1. Final Run

Branch `claude/quirky-brown-a188wd`. All runs use the Mock provider, with outside network requests blocked.

| Check | Command | Result |
| --- | --- | --- |
| Types | `pnpm typecheck` | Clean |
| Unit, API and integration | `pnpm test` (Vitest) | 107 files, 1,223 tests, all passed |
| Browser (end to end) | `pnpm e2e` (Playwright, Chromium) | 21 spec files, 152 tests, all passed (8.6 min) |

A failing test was always fixed, never skipped. No test in the suite is skipped or marked as expected to fail.

## 2. Test Types in the Brief

| Brief's test type | Where | What it proves |
| --- | --- | --- |
| Unit | `apps/web/src/**/*.test.ts`, `packages/*/src/*.test.ts`, `apps/api/src/replies/rules.test.ts`, `apps/api/src/airis/validation.test.ts`, `apps/api/src/activity/*.test.ts` | Pure rules: focus and effort derivation, struggle signals, validation rules, consolidation rules, view logic in the web app (no business logic in components), contracts, schema and DDL match, scenario data validation (fictional NRICs and phones). |
| API | `apps/api/src/*.test.ts` (for example `api.test.ts`, `demo-control.test.ts`, `governance.test.ts`, `gold-*.test.ts`, `optimization.test.ts`) | Every route through Fastify `inject`: status codes, response shapes parsed with the zod contracts, permissions, and the audit rows written. |
| Integration | `apps/api/src/exit-check.test.ts`, `phase4-exit.test.ts`, `phase5-6-exit.test.ts`, `apps/simulator/src/*.test.ts`, `tests/*.test.ts` | The API, the simulator, Mailpit (fake) and the model adapters (fake servers) working together; the phase exit checks from `docs/BUILD_PLAN.md`. |
| End to end | `tests/e2e/*.spec.ts` | The three processes started for real; a person signs in and works in Chromium. Every spec blocks outside requests. |
| Security | `apps/api/src/security.test.ts` | See section 3. |
| Behavioural | `activity/*.test.ts`, `agent-activity.test.ts`, `proactive-assist.test.ts`, `pending-party.test.ts`, `send-pause.test.ts`, `pacing-exceptions.test.ts`, `channels.test.ts`, `optimization.test.ts` | Focus, effort, struggle, pending party, cooldown, bursts and optimization from recorded events, with fixed clocks. Prolonged focus alone never raises a struggle level; effort never counts a second twice. |
| AI validation | `response-validation.test.ts`, `airis/validation.test.ts`, `ai.test.ts`, `cache.test.ts`, `phase7.test.ts`, `governance.test.ts` (AI decision logging) | The nine criteria, each at guidance, warning or hard stop as governance says; criteria a rule cannot decide show Not Assessed, never Pass; model output validated against its schema; provider, model, prompt version, latency, tokens and cost logged. |
| Failure and recovery | `apps/api/src/failure-recovery.test.ts` | See section 4. |

## 3. Security Suite

`apps/api/src/security.test.ts` reads the real route list from the app, so a new route is covered without editing the test.

- **Route sweep.** Without a session, every route answers 401 `{ error }` except an exact public list (sign-in, health, `GET /v1/meta`
  and the display settings the sign-in page loads). Never an unhandled 500. A new route is closed until it is listed.
- **The simulator's private key.** The seven simulator-only routes (channel webhooks and customer turns) answer 401 to every person,
  Chiew included, and work with the key; a wrong, shortened or upper-cased key is 401. With the key alone, only the eleven routes the
  simulator needs answer. The key does not lift a person's own limits (an Agent with it still gets 403 on the Demo Control Center), and
  it appears in no response, header or audit row. Chat actions are audited as the person who did them, not the chat's agent.
- **Settings.** Every settings change answers 403 to an Agent and a QA Reviewer, writes one `access.denied` each and changes nothing;
  a Team Lead's valid change is 200, an invalid one 400.
- **Masked fields.** Reveal answers 403 before verification (audited `chat.reveal_denied`), needs a signed-in person, and returns one
  field for 3 seconds, audited `chat.field_revealed` without the value. No full NRIC, phone or name appears in the chat list, chat,
  audit trail, trace, demo events or event stream.
- **Model keys.** A fake key appears in no response body or header of any route, nor in `audit_events` or `ai_usage`.
- **Live Production.** Sign-in answers 403 unless `LIVE_PRODUCTION_ENABLED` is exactly `true`, even with the right password, and is
  audited; a production session is refused everywhere once the flag is off again.
- **Append-only tables.** UPDATE and DELETE are refused through SQL and Drizzle (only rows past the retention period can go).
- **Hostile input.** Quotes, SQL and `../` in ids, hostile query strings, oversized bodies (413), malformed JSON, a poisoned
  prototype, plain text and unreadable types each answer 4xx with `{ error }`, never 500, and the database is intact.
- **Two worlds.** A Simulator session, or the simulator's key alone, gets 404 for a Live chat or customer on every route, and a Live
  session the same for a Simulator chat. Only the key may read both worlds' events (`GET /v1/events?world=all`); a person's Simulator
  session asking for both gets the Simulator world only.

The suite found four real gaps, all fixed before the final run: a request with no session could read and act on Live chats; the
simulator's demo controls could change a Live chat; reveal worked without a sign-in and was audited as the chat's agent; and a model
client that threw made every send answer 500. Adding the simulator's key then closed three more: about 55 routes that still answered
without a session, the simulator's Live routes returning a fictional Live customer's full phone and name to anyone, and chat actions
recorded as the chat's agent whoever made them. It also found that any Simulator session could read the Live world's events with
`?world=all`; only the key can now. A test that failed now and then led to one more fix: the audit log's phone mask also caught
digits inside random message and correlation ids (about 1 row in 230), which broke tracing; it now masks only a value that is a phone.

## 4. Failure and Recovery Suite

`apps/api/src/failure-recovery.test.ts`:

- **Model provider fails** (a time-out, a 500, or a client that throws): the rules still validate the reply, criteria
  that needed the model are Not Assessed, the send follows governance (warn holds, block stops, guide sends), and `ai_usage` keeps
  only the error code: no message, key or prompt.
- **Duplicate delivery:** the same channel message id twice makes one message, one after the other or at the same time, on WhatsApp,
  Live Chat and Email.
- **Restart:** a second app on the same database keeps settings, chats, messages, audit rows and AI usage; sessions end, and signing
  in again works.
- **Event stream:** a client that disconnects is unsubscribed and receives new events once it reconnects.
- **Errors:** an unknown route is a JSON 404; an internal error is a plain 500 with no message, stack or value, and the chat works
  again after, including an error thrown under the chat's lock.
- **A refused send changes nothing:** 409 `send_paused` writes no message and no audit row (as `docs/send-pause.md` says); 409
  `burst_settling` writes one `chat.burst_guard_warned`; a blocked reply writes `chat.message_blocked` with no draft text; an ended
  chat writes nothing.

## 5. Browser Specs

Each spec starts the API, the simulator and the web app on its own ports with its own database, blocks every outside request, and
ends with a check that the browser (and, for specs 20 to 22, the API and simulator) asked only this machine and showed no page
errors.

| Spec | What a person does in it |
| --- | --- |
| `01-workbench` | Pulse Check greeting, four customers in 3 of 3 slots, journey analytics, NRIC refused before verification and shown for 3 s after, a promise blocked with a rewrite, the abuse policy. |
| `02-caira` | Survey on close, held while a case is open, reply read from the mailbox, evaluation with evidence and model versions, human approval for high risk. |
| `03-quality` | AI spend and ROI from `ai_usage`, voice evaluation evidence, QA calibration: overriding a review changes the counts. |
| `04-reset` | `pnpm db:reset` returns the start state in under 10 s. |
| `05-offline` | No process on the stack tried to leave the machine; the built web app references no outside URL and ships its own fonts. |
| `06-workbench-option1` | Header, inbox, conversation and composer layout at both screen sizes, blocked promise, keyboard use, Case Check. |
| `07-gold-cases` | Gold Case library, two-person review, Agent Brief, playbook steps. |
| `08-inbox-moods` | Nine moods, waiting filters, reminders, auto-close, inbox order. |
| `09-reply-consolidation` | Settings turned on by the Team Lead, greeting warning, held waiting note, bundled questions, WhatsApp Cost, LLM Call Log, audited CSV exports. |
| `12-inquiries` | A second inquiry in one chat, reveal denied until its checks pass, Find an Account, another owner's account needing authorisation. |
| `13-articulator`, `18-articulate` | Articulator reader card, draft check, on-demand rewrite. |
| `14-waiting-switch` | Waiting for Agent or Customer, set by hand and detected. |
| `15-send-pause` | Send pause after a reply; remaining time and the next customer named. |
| `16-next-step-audit` | No Next Step check before close; the chat's Audit Trail. |
| `17-live`, `18-live-gaps`, `19-live-caira` | Live mode with fictional Sutera Pay customers: worlds kept apart, Case Check, Close Chat, Live surveys. |
| `20-demo-control` | Sets A to D started from the Demo Control Center, each customer arrives once on the right channel, event stream with correlation ids and traces, Customer View message reaches the Workbench, Reset, a QA Reviewer refused. |
| `21-monitoring` | An agent's focus, switches and reply recorded, seen by the Team Lead in Agent Monitoring with the interaction drawer and timeline; the agent sees only themself; report download audited. |
| `22-send-guards` | Hard stop and Use Rewrite, warning and Send Anyway (audited), pending party detected from the reply, cooldown with an audited override, burst note with one warning. |

Screenshots from specs 20 to 22 are in `docs/delivery/evidence/` (1366 × 768):

| File | Shows |
| --- | --- |
| `20-demo-control-set-b.png` | Scenario B running: Customer View, state cards, event stream with correlation ids, API status bar. |
| `20-demo-workbench-set-b.png` | The Workbench for set B: 3 of 3 slots in use, the fourth customer kept warm. |
| `20-demo-control-refused.png` | A QA Reviewer opening the Demo Control Center: Demo Control Needed. |
| `21-monitoring-team.png` | Agent Monitoring, Team View, as the Team Lead. |
| `21-monitoring-interaction.png` | The interaction drawer: effort figures and focus timeline. |
| `22-guards-hard-stop.png` | Message Blocked with the rewrite offered. |
| `22-guards-warning.png` | Airis Warns Before Sending, with Send Anyway. |
| `22-guards-cooldown-override.png` | Send counting down, with Send During Cooldown and its reasons. |
| `22-guards-burst.png` | The burst note and its single warning. |

Bugs these specs found, fixed before the final run: a Send Anyway reply's card still asked for a decision over an empty box; the
inbox showed a sub-second burst as "0 s" while the composer said 1 second.

## 6. Known Limits of the Evidence

- **Real model.** The Claude and OpenAI adapters are tested against fake servers. `pnpm live:smoke` with a real key has not been run
  in this round (`docs/BUILD_PLAN.md`, Open Items).
- **Real channels.** Daisy, Meta WhatsApp and the ticketing system are not connected (forbidden until approved), so channel tests use
  the dairis webhooks with fictional customers.
- **Simulator sign-in.** Signing in to the Simulator still needs no password, by design: judges pick a fictional demo person. So a
  route that needs "a session" keeps out a script that has not signed in, not a determined visitor. The Live world keeps its own
  password and stays off.
- **One shared key.** The simulator's key is one secret on the host, shared by the API and the simulator through `data/simulator.key`
  or `SIMULATOR_KEY`. Anyone who can read that file can act as the simulator; it is not rotated automatically (delete the file and
  restart both processes to change it).
