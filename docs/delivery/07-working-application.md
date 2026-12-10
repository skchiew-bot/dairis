# 07 · Working Application

The working application is this repository, run on one laptop. It is a demonstration build of Daisy (the interaction platform) with
Airis (the intelligence) inside it. Every customer is fictional and every channel is played by a local simulator.

## 1. Start It

```bash
pnpm install
```

```bash
docker compose up -d
```

```bash
pnpm demo
```

Then open http://localhost:5173. `pnpm demo` rebuilds the demo database from `packages/scenarios` and starts three processes:

| Process | Port | What it is |
| --- | --- | --- |
| Web app (`apps/web`) | 5173 | The Daisy screens. Calls only the Airis API. |
| Airis API (`apps/api`) | 4000 | Every rule, decision, record and event. |
| Simulator (`apps/simulator`) | 4100 | Plays the customers on WhatsApp, Live Chat and Email through the API's channel routes. |
| Mailpit (Docker) | 1025, 8025 | A local mailbox for survey and email traffic. |

## 2. Screens

| Screen | Address | Who |
| --- | --- | --- |
| Sign In | `/` | Everyone. Simulator (fictional demo people) or Live Production (off until approved). |
| Workbench | `/workbench` | Agents: inbox, conversation, composer with the Airis checks, Airis column. |
| Caira Survey Insights | `/survey` | Survey results and evaluations. |
| Quality and ROI | `/quality` | Quality, Articulator AI and WhatsApp Cost figures. |
| Gold Cases | `/gold-cases` | Library, submission and review of Gold Cases and playbooks. |
| Agent Monitoring | `/monitoring` | Focus, effort, struggle, cooldown effectiveness and help offers. The whole team needs `monitoring.view_team`. |
| Demo Control Center | `/demo` | Presenters (`demo.control`): scenario sets A to D, customer view, state, event stream, API status, Reset. |
| Settings | gear icon | Everyone can read; changes need `settings.manage`. |

## 3. Demo People

| Person | Role | Permissions |
| --- | --- | --- |
| Chiew | Agent, presenter | `gold_case.submit`, `demo.control` |
| Rina K. | Team Lead | `gold_case.submit`, `gold_case.review`, `monitoring.view_team`, `settings.manage`, `demo.control` |

## 4. How to Check It Works

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm e2e
```

`pnpm test` runs the unit and API tests (Vitest). `pnpm e2e` starts its own stacks on separate ports and drives the real app in Chromium
(Playwright), with every outside network request blocked. Results and screenshots go to `test-results/e2e`. The latest results are
recorded in `09-test-evidence.md`.

## 5. What It Does Not Do

- It does not connect to live Daisy, Meta WhatsApp, a chat vendor, a mail provider or a ticketing system.
- Live Production sign-in is refused (403) until `LIVE_PRODUCTION_ENABLED` is approved and set.
- Social messaging channels are not included (planned for Q1 2027).

Feature by feature status: `10-feature-readiness-matrix.md`.
