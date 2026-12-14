/** Entry point: `npm start`. Loads .env if present, starts the local app on 127.0.0.1. */
import { existsSync } from "node:fs";
import { loadConfig } from "./app/config.js";
import { createApp } from "./app/create-app.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const log = (level: string, message: string) => {
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}`;
  if (level === "error" || level === "warn") console.error(line);
  else console.log(line);
};

try {
  const config = loadConfig(process.env);
  const app = await createApp(config, { env: process.env, fetch, log });
  const url = await app.listen();
  log("info", `listening on ${url}`);
  log("info", `pairing token (paste into the extension): ${app.pairingToken}`);
  const status = app.host.status();
  log("info", status.active === null ? "no recognition provider is active: choose one in the providers settings" : `active provider: ${status.active} (${status.state})`);

  const shutdown = (signal: string) => {
    log("info", `${signal} received, shutting down`);
    app.close().then(
      () => process.exit(0),
      (e: unknown) => {
        log("error", `shutdown failed: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
      },
    );
  };
  process.once("SIGINT", () => { shutdown("SIGINT"); });
  process.once("SIGTERM", () => { shutdown("SIGTERM"); });
} catch (e) {
  log("error", e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
