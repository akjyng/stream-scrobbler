/** Wires the app together: data directory, database, providers, pipeline and HTTP server. */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { VERSION } from "../index.js";
import { dailyCapFor, loadAppSettings } from "./app-settings.js";
import { originChecker, type AppConfig } from "./config.js";
import { openDatabase } from "./db/database.js";
import { Repository } from "./db/repository.js";
import { DurationLookup } from "./metadata/duration-lookup.js";
import { ItunesSource } from "./metadata/itunes.js";
import { RecognitionPipeline } from "./pipeline.js";
import { parseProviderConfig, serializeProviderConfig, type ProviderConfig } from "./providers/config.js";
import { ProviderHost } from "./providers/host.js";
import { loadProviders } from "./providers/loader.js";
import type { Env } from "./providers/settings.js";
import { buildServer } from "./server.js";

export const DEFAULT_PROVIDER_CONFIG: ProviderConfig = { providers: ["@stream-scrobbler/provider-audd"], active: null };
const TICK_MS = 15_000;

export interface App {
  readonly repo: Repository;
  readonly host: ProviderHost;
  readonly pipeline: RecognitionPipeline;
  readonly server: FastifyInstance;
  readonly pairingToken: string;
  /** Start listening on 127.0.0.1; resolves to the base URL. */
  listen(): Promise<string>;
  close(): Promise<void>;
}

export interface AppDeps {
  readonly env: Env;
  readonly fetch: typeof fetch;
  readonly log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
}

function readProviderConfig(path: string): ProviderConfig {
  if (!existsSync(path)) {
    writeFileSync(path, serializeProviderConfig(DEFAULT_PROVIDER_CONFIG));
    return DEFAULT_PROVIDER_CONFIG;
  }
  const parsed = parseProviderConfig(readFileSync(path, "utf8"));
  if (!parsed.ok) throw new Error(`${path}: ${parsed.error}`);
  return parsed.config;
}

function ensureProviderDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const pkg = join(dir, "package.json");
  if (!existsSync(pkg)) {
    writeFileSync(pkg, `${JSON.stringify({ name: "scrobbler-providers", private: true, description: "Recognition providers installed with npm install <package>", dependencies: {} }, null, 2)}\n`);
  }
}

export async function createApp(config: AppConfig, deps: AppDeps): Promise<App> {
  mkdirSync(config.dataDir, { recursive: true });
  if (config.dbPath !== ":memory:") mkdirSync(dirname(config.dbPath), { recursive: true });
  const providerDir = join(config.dataDir, "providers");
  ensureProviderDir(providerDir);
  const configPath = join(config.dataDir, "providers.json");
  let providerConfig = readProviderConfig(configPath);

  const db = openDatabase(config.dbPath);
  const repo = new Repository(db);
  let pairingToken = repo.getKv("pairing_token");
  if (pairingToken === undefined) {
    pairingToken = randomBytes(32).toString("base64url");
    repo.setKv("pairing_token", pairingToken);
  }

  const loaded = await loadProviders(providerConfig.providers, { providerDir });
  for (const l of loaded) {
    if (l.status === "failed") deps.log?.("warn", `provider ${l.packageName}: ${l.error}`);
  }

  const billing = new Map(loaded.flatMap((l) => (l.status === "loaded" ? [[l.provider.manifest.id, l.provider.manifest.limits.billing] as const] : [])));

  const host = new ProviderHost({
    loaded,
    active: providerConfig.active,
    settingsStore: repo.providerSettings,
    usageStore: repo.usageStore,
    env: deps.env,
    fetch: deps.fetch,
    capturePrefs: () => {
      const s = loadAppSettings(repo);
      return s.clipLengthSec === undefined ? { captureIntervalSec: s.captureIntervalSec } : { captureIntervalSec: s.captureIntervalSec, clipLengthSec: s.clipLengthSec };
    },
    userDailyCap: (id) => dailyCapFor(loadAppSettings(repo), id, billing.get(id)),
    onActiveChange: (active) => {
      providerConfig = { ...providerConfig, active };
      writeFileSync(configPath, serializeProviderConfig(providerConfig));
    },
    ...(deps.log && { log: deps.log }),
  });

  const pipeline = new RecognitionPipeline({
    repo,
    host,
    durations: new DurationLookup([new ItunesSource(deps.fetch)], repo),
    playSettings: () => loadAppSettings(repo),
    ...(deps.log && { log: deps.log }),
  });

  let boundPort = config.port;
  const server = await buildServer({
    repo,
    host,
    pipeline,
    pairingToken,
    isAllowedOrigin: (origin) => originChecker({ port: boundPort, extensionId: config.extensionId })(origin),
    version: VERSION,
  });

  const timer = setInterval(() => {
    pipeline.tick().catch((e: unknown) => deps.log?.("error", `tick failed: ${e instanceof Error ? e.message : String(e)}`));
  }, TICK_MS);
  timer.unref();

  return {
    repo,
    host,
    pipeline,
    server,
    pairingToken,
    async listen() {
      await server.listen({ host: "127.0.0.1", port: config.port });
      const address = server.server.address();
      boundPort = typeof address === "object" && address !== null ? address.port : config.port;
      return `http://127.0.0.1:${String(boundPort)}`;
    },
    async close() {
      clearInterval(timer);
      await server.close();
      await host.dispose();
      db.close();
    },
  };
}
