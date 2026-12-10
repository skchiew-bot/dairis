# Hosted Demo on Dokploy

One container runs the web app, the Airis API, the chat simulator and Mailpit. The API serves
the web app on port 4000, so a Cloudflare Tunnel needs one address. Mailpit listens inside the
container only. Simulated data only.

## Dokploy Application (Dockerfile)
1. **Create Service → Application.** Provider GitHub, your account and fork (for example
   `farizhuhu/dairis`), branch `main`.
2. **Build Type:** Dockerfile, path `Dockerfile`, context `.`.
3. **Advanced → Volumes / Mounts:** add a volume mount, mount path `/app/data`. Without it every
   deploy re-seeds the database and loses chats.
4. **Advanced → Ports:** published port `4000` (or a free one) → target port `4000`, TCP.
5. **Environment:** see below.
6. **Deploy.** The first start seeds about 290,000 history rows, which takes a few minutes; the
   log shows `Airis API on http://0.0.0.0:4000` when it is ready. Later deploys start in about 15 s.

## Environment
```
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=<your key>
LIVE_PRODUCTION_ENABLED=true
LIVE_USERNAME=<from live:setup>
LIVE_PASSWORD_HASH=scrypt:<salt>:<hash>
```
- The site opens straight on the Daisy · Airis sign-in page, where visitors choose Simulator or
  Live. Simulator needs no password; Live needs `LIVE_USERNAME` and its password.
- Live sign-in: on a laptop run `pnpm live:setup --env live.env`. Copy `LIVE_USERNAME`, and copy
  `LIVE_PASSWORD_HASH` with each `$` changed to `:` (both forms work; the colon form survives
  hosts that read `$` as a variable). Delete `live.env` afterwards.
- Optional: `ANTHROPIC_MODEL` (default claude-haiku-5-5), `AI_PROVIDER_LIVE`, `FREE_TEXT_MODE=true`,
  `LIVE_MAX_CUSTOMERS` (default 12), `LIVE_DAILY_BUDGET_RM` (default 10).
- The key stays in the API process; it is never built into the image.
- The chat simulator's private key needs no setting. On first start the API writes a random one to
  `/app/data/simulator.key` (on the mounted volume, readable by the container's user only) and the
  simulator, in the same container, reads it from there. It lets the simulator post the channel
  webhooks and customer turns, which no visitor's session can. To set your own instead, add
  `SIMULATOR_KEY=<at least 32 characters>` to the environment. To change it, delete the file and
  restart. Never put it in the web app.

## Cloudflare Tunnel
Public hostname → service `HTTP` `localhost:<published port>` (cloudflared on the server).
Leave Dokploy's Domains tab empty: the tunnel goes straight to the port.

## Reset Between Judges
Set `RESET_DB_ON_START=true` and redeploy (set it back afterwards), or in the container terminal
run `pnpm db:reset`, then restart the service.

## Docker Compose Instead
`docker-compose.deploy.yml` runs the same image with Mailpit as its own service. In Dokploy: Compose
service, compose path `./docker-compose.deploy.yml`, same environment. In a Compose `.env`, keep the
hash in the colon form or wrap a `$` hash in single quotes.
