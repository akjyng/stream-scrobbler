/** Wires the app together: data directory, database, providers, pipeline and HTTP server. */
import { LastfmClient, LastfmError } from "./lastfm/client.js";
import { LastfmService } from "./lastfm/service.js";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { VERSION } from "../index.js";
import { dailyCapFor, loadAppSettings } from "./app-settings.js";
import { UpdateCheck } from "./update-check.js";
import { originChecker, type AppConfig } from "./config.js";
import { openDatabase } from "./db/database.js";
import { Repository } from "./db/repository.js";
import { ArtworkLookup, FallbackArtwork, PlayCovers, ProviderArtwork } from "./metadata/artwork.js";
import { DeezerSource } from "./metadata/deezer.js";
import { DurationLookup } from "./metadata/duration-lookup.js";
import { ItunesSource } from "./metadata/itunes.js";
import { RecognitionPipeline } from "./pipeline.js";
import { LocalCatalogue } from "./providers/catalogue.js";
import { parseProviderConfig, providersToLoad, serializeProviderConfig, type AvailableProvider, type ProviderConfig } from "./providers/config.js";
import { installLocalProvider, type InstallResult } from "./providers/installer.js";
import { ProviderHost } from "./providers/host.js";
import { loadProviders } from "./providers/loader.js";
import type { Env } from "./providers/settings.js";
import { KEY_SERVICES, ServiceKeys, type KeyPair, type KeyService } from "./service-keys.js";
import { buildServer, type StartupControl } from "./server.js";
import { HelixClient, HelixError } from "./twitch/helix.js";
import { StreamTracker } from "./twitch/streams.js";
import { VodResolver } from "./twitch/vods.js";

/** Built-in providers (BUILT_IN_PROVIDERS) are always loaded, so the default lists none. */
export const DEFAULT_PROVIDER_CONFIG: ProviderConfig = { providers: [], active: null };
const TICK_MS = 15_000;

export interface App {
  readonly repo: Repository;
  readonly host: ProviderHost;
  readonly pipeline: RecognitionPipeline;
  readonly lastfm: LastfmService;
  readonly updates: UpdateCheck;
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
  /** Folder with the built review page, when it isn't next to the sources. */
  readonly uiDir?: string;
  /** How to import built-in providers, when they aren't in node_modules. */
  readonly importBundled?: (packageName: string) => Promise<unknown>;
  /** Starting with the computer, where that is possible. */
  readonly startup?: StartupControl;
  /** How "Install" on the Providers page installs a local folder. Defaults to npm. */
  readonly installProvider?: (entry: AvailableProvider, options: { readonly dataDir: string }) => Promise<InstallResult>;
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

  const loaderOptions = { providerDir, ...(deps.importBundled && { importBundled: deps.importBundled }) };
  const loaded = await loadProviders(providersToLoad(providerConfig), loaderOptions);
  for (const l of loaded) {
    if (l.status === "failed") deps.log?.("warn", `provider ${l.packageName}: ${l.error}`);
  }


  // Read from the host, so providers installed while running get their default cap too.
  const billingOf = (id: string) => host.list().find((p) => p.id === id)?.manifest?.limits.billing;
  const host: ProviderHost = new ProviderHost({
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
    userDailyCap: (id): number | undefined => dailyCapFor(loadAppSettings(repo), id, billingOf(id)),
    onActiveChange: (active) => {
      providerConfig = { ...providerConfig, active };
      writeFileSync(configPath, serializeProviderConfig(providerConfig));
    },
    ...(deps.log && { log: deps.log }),
  });

  // Keys can be added or changed on the settings page, so the clients are looked up on each use.
  let helix: HelixClient | undefined;
  let lastfmClient: LastfmClient | undefined;
  const helixFor = (k: KeyPair) => new HelixClient({ clientId: k.id, clientSecret: k.secret, fetch: deps.fetch });
  const lastfmFor = (k: KeyPair) => new LastfmClient({ apiKey: k.id, sharedSecret: k.secret, fetch: deps.fetch });
  const keys = new ServiceKeys({
    env: deps.env,
    repo,
    check: async (service, pair) => {
      try {
        await (service === "twitch" ? helixFor(pair) : lastfmFor(pair)).checkCredentials();
        return "ok";
      } catch (e) {
        return (e instanceof LastfmError && e.kind === "config") || (e instanceof HelixError && e.kind === "auth") ? "refused" : "unreachable";
      }
    },
    onChange: (service, before, after) => {
      connect(service);
      if (service === "twitch") streams.reset();
      // A Last.fm session only works with the API key it was made with.
      else if (after === undefined || (before !== undefined && before.id !== after.id)) lastfm.disconnect();
    },
  });
  const connect = (service: KeyService) => {
    const pair = keys.get(service);
    if (service === "twitch") helix = pair && helixFor(pair);
    else lastfmClient = pair && lastfmFor(pair);
  };
  for (const service of KEY_SERVICES) connect(service);
  if (!helix) deps.log?.("info", "Twitch isn't set up: plays get no stream times or VOD links");
  const streams = new StreamTracker(() => helix, { refreshSec: () => loadAppSettings(repo).streamRefreshSec });
  const vods = new VodResolver(
    { findArchive: (userId, streamId) => helix?.findArchive(userId, streamId) ?? Promise.reject(new Error("Twitch isn't set up")) },
    repo,
    deps.log ? { log: deps.log } : {},
  );

  const coverSources = [new ItunesSource(deps.fetch), new DeezerSource(deps.fetch), new ProviderArtwork(host)];
  const covers = new PlayCovers(new ArtworkLookup(new FallbackArtwork(coverSources), repo));
  // Turning covers off also stops the lookups.
  const artwork: Pick<PlayCovers, "get"> = { get: (play) => (loadAppSettings(repo).showArtwork ? covers.get(play) : null) };

  const pipeline = new RecognitionPipeline({
    repo,
    host,
    streams,
    vods,
    durations: new DurationLookup([new ItunesSource(deps.fetch)], repo),
    playSettings: () => loadAppSettings(repo),
    artwork,
    clipSpacing: () => {
      const settings = loadAppSettings(repo);
      // The provider may need a longer interval than the setting.
      return { ...settings, captureIntervalSec: host.captureConfig()?.captureIntervalSec ?? settings.captureIntervalSec };
    },
    ...(deps.log && { log: deps.log }),
  });

  if (!lastfmClient) deps.log?.("info", "Last.fm isn't set up: add its API key under Settings to scrobble");
  const lastfm = new LastfmService({
    repo,
    get api() {
      return lastfmClient;
    },
    ...(deps.log && { log: (level: "info" | "warn", message: string) => deps.log?.(level, message) }),
  });

  const updates = new UpdateCheck({
    current: VERSION,
    fetch: deps.fetch,
    enabled: () => loadAppSettings(repo).checkForUpdates,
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
    streams,
    ...(deps.uiDir !== undefined && { uiDir: deps.uiDir }),
    get vods() {
      return helix && vods;
    },
    keys,
    updates,
    ...(deps.startup && { startup: deps.startup }),
    lastfm,
    artwork,
    catalogue: new LocalCatalogue({
      dataDir: config.dataDir,
      host,
      getConfig: () => providerConfig,
      saveConfig: (c) => {
        providerConfig = c;
        writeFileSync(configPath, serializeProviderConfig(c));
      },
      install: (entry) => (deps.installProvider ?? installLocalProvider)(entry, { dataDir: config.dataDir }),
      load: (pkg) => loadProviders([pkg], loaderOptions),
    }),
  });

  const timer = setInterval(() => {
    pipeline.tick().catch((e: unknown) => deps.log?.("error", `tick failed: ${e instanceof Error ? e.message : String(e)}`));
    if (helix) vods.tick().catch((e: unknown) => deps.log?.("error", `VOD tick failed: ${e instanceof Error ? e.message : String(e)}`));
    void updates.tick();
    if (loadAppSettings(repo).autoScrobble) void lastfm.autoScrobble();
  }, TICK_MS);
  timer.unref();

  return {
    repo,
    host,
    pipeline,
    lastfm,
    updates,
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
      await lastfm.idle(); // a song cut off while sending would need checking by hand
      await host.dispose();
      db.close();
    },
  };
}
