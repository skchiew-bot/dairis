import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadScenarios } from "@dairis/scenarios";
import { createSimulator, timingsFromEnv } from "./simulator.js";

/**
 * Chat simulator process: plays the customers and decides nothing; the API runs all Airis logic.
 * Listens for agent.status_changed on the API's event stream, then posts the scripted customer messages
 * to POST /v1/channels/whatsapp/webhook in WhatsApp webhook shape. GET /health on SIM_PORT.
 */
// The repository's .env, read exactly as the API reads it (a variable already set wins), so a SIMULATOR_KEY set there reaches both
// processes. Test stacks set DAIRIS_NO_DOTENV=1.
const envFile = new URL("../../../.env", import.meta.url);
if (process.env.DAIRIS_NO_DOTENV !== "1" && existsSync(envFile)) process.loadEnvFile(envFile);

const port = Number(process.env.SIM_PORT ?? 4100);
const apiUrl = process.env.API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4000}`;
const scenarios = loadScenarios();
const sim = createSimulator({ apiUrl, timings: timingsFromEnv(), log: (l) => console.log(`[sim] ${l}`) });

createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "chat-simulator", scenarios: scenarios.chats.map((c) => c.id), ...sim.status() }));
    return;
  }
  res.writeHead(404).end();
}).listen(port, "127.0.0.1", () => {
  console.log(`Chat simulator on http://localhost:${port} playing ${scenarios.chats.map((c) => c.customer.fullName).join(", ")}; API at ${apiUrl}`);
  void sim.start();
});
