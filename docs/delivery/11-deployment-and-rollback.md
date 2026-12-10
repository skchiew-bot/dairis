# 11. Deployment and Rollback

The demonstration environment is isolated: synthetic customers, a local SQLite database and a
chat simulator in place of the real channels. Nothing here connects to live Daisy, Meta WhatsApp,
the ticketing system or real customer data, and Live Production stays disabled
(`LIVE_PRODUCTION_ENABLED=false`) until it is approved.

## 11.1 Local Deployment (Demo Laptop)

Prerequisites: Node 22 or later, pnpm 10, Docker (for Mailpit).

```bash
pnpm install
```

```bash
docker compose up -d
```

```bash
pnpm demo
```

`pnpm demo` resets the database to the start state, checks Mailpit, then starts the web app
(5173), the Airis API (4000) and the chat simulator (4100). Open `http://localhost:5173`, choose
**Simulator** and sign in.

The Mock AI provider is the default and needs no network. To show model checks, put a key in
`.env` (`AI_PROVIDER=anthropic` or `openai` with its key). Keys stay in `.env` and the API
process; they are never sent to the browser or written to logs.

The chat simulator proves who it is with a private key, not a sign-in. Nothing needs setting up:
on first start the API writes a random key to `data/simulator.key` (beside the database, readable
by its owner only, kept out of git) and the simulator reads the same file. `SIMULATOR_KEY` in
`.env` (at least 32 characters) overrides it. To change the key, delete the file and restart.

## 11.2 Hosted Deployment

One container runs the web app, the API, the simulator and Mailpit. Steps, environment and the
Cloudflare Tunnel are in `docs/DEPLOY.md`. The database lives on a mounted volume (`/app/data`).

## 11.3 Release Checks

Run before every release, from a clean checkout of the release commit:

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm e2e
```

All three must pass. Evidence for the release is in `09-test-results-and-evidence.md`.

## 11.4 Configuration Switches (Runtime Rollback)

Each capability can be turned off without a redeploy, from **Settings** (needs the
`settings.manage` permission; every change is audited with its before and after values and listed
in the Settings History card).

| Capability | Switch | Off Means |
| --- | --- | --- |
| Focus and effort tracking | Settings → Agent Activity → Track Agent Focus | No focus signals stored; effort shows observed figures only from messages |
| Agent nudges | Settings → Agent Activity → Airis Help Nudges for Agents | Struggle still assessed for leads; no nudge to the agent |
| Send cooldown | Settings → Chat Timing → Pause Send After a Reply (0 s) | Send stays on after a reply |
| Live Chat cooldown | Settings → Conversation Pacing → Live Chat Cooldown | Live Chat follows the WhatsApp pause |
| Cooldown exceptions | Settings → Conversation Pacing | Overrides and essential bypass off |
| Burst guard | Settings → Conversation Pacing → Burst Guard (Off) | No burst warning |
| Response validation | Settings → Response Validation (each criterion Off) | That criterion is not checked |
| Message optimization | Settings → Message Optimization (Recommend or Automatic Hold) | Choose the earlier hold behaviour |

Environment switches, read at start-up (restart the API):

| Variable | Effect |
| --- | --- |
| `AI_PROVIDER=mock` | Back to the offline Mock provider |
| `REPLY_CONSOLIDATION_MODE=hold` | Optimization default becomes the earlier automatic hold |
| `SEND_PAUSE=off` | Cooldown default 0 s |
| `CHAT_REMINDERS=off` | Reminders and auto-close off by default |
| `NEXT_STEP_CHECK=off` | No Next Step off by default |
| `LIVE_PRODUCTION_ENABLED=false` | Live sign-in refused (403) |
| `SIMULATOR_KEY` | The simulator's private key, instead of `data/simulator.key` (restart the API and the simulator) |

## 11.5 Code Rollback

Each wave was merged to the work branch as its own merge commit, so a wave can be reverted on its
own:

```bash
git log --oneline --merges
```

```bash
git revert -m 1 <merge commit>
```

Then run the release checks (11.3) and reset the database (11.6). Schema changes add tables and
columns only; reverting code that added a column leaves the column unused and harmless, and
`pnpm db:reset` rebuilds the schema from the reverted `packages/db/src/ddl.ts`.

For the hosted demo, redeploy the previous commit in Dokploy (Deployments → the earlier deployment
→ Redeploy), then reset as below.

## 11.6 Data Reset and Recovery

| Need | Action |
| --- | --- |
| Between judges, keep the audit history | Demo Control Center → **Reset** (Simulator world only; audit and AI usage rows are kept) |
| Fresh start | `pnpm db:reset` (rebuilds the schema and seed), then restart the API |
| Hosted fresh start | Set `RESET_DB_ON_START=true` and redeploy, then set it back |
| Corrupt database | Stop the API, delete `data/airis.db`, run `pnpm db:reset` |

The append-only tables (`audit_events`, `ai_usage`, `wa_service_messages`, `reply_interventions`)
refuse updates and early deletes at the database level. Only a full `pnpm db:reset` recreates
them.
