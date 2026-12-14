/**
 * Providers listed under `available` in providers.json, installable from the review page.
 * Installing copies the local folder into the provider directory, adds the package to
 * `providers`, and loads it into the running host (no restart needed the first time).
 */
import type { AvailableProviderInfo, ProviderCatalogue } from "../server.js";
import type { AvailableProvider, ProviderConfig } from "./config.js";
import type { ProviderHost } from "./host.js";
import type { installLocalProvider } from "./installer.js";
import type { LoadedProvider } from "./loader.js";

export interface LocalCatalogueOptions {
  readonly dataDir: string;
  readonly host: ProviderHost;
  readonly getConfig: () => ProviderConfig;
  readonly saveConfig: (config: ProviderConfig) => void;
  readonly install: (entry: AvailableProvider) => ReturnType<typeof installLocalProvider>;
  /** Load one package from the provider directory. */
  readonly load: (packageName: string) => Promise<LoadedProvider[]>;
}

export class LocalCatalogue implements ProviderCatalogue {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: LocalCatalogueOptions) {}

  available(): AvailableProviderInfo[] {
    const present = new Set(this.opts.host.list().filter((p) => p.status === "loaded").map((p) => p.packageName));
    return (this.opts.getConfig().available ?? []).map((a) => ({
      package: a.package,
      ...(a.name !== undefined && { name: a.name }),
      ...(a.description !== undefined && { description: a.description }),
      installed: present.has(a.package),
    }));
  }

  install(packageName: string): ReturnType<ProviderCatalogue["install"]> {
    const run = this.queue.then(() => this.installNow(packageName));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async installNow(packageName: string): ReturnType<ProviderCatalogue["install"]> {
    const entry = this.opts.getConfig().available?.find((a) => a.package === packageName);
    if (!entry) return { ok: false, error: `"${packageName}" isn't listed as available in providers.json` };
    const wasLoaded = this.opts.host.list().find((p) => p.packageName === packageName && p.status === "loaded");

    const installed = await this.opts.install(entry);
    if (!installed.ok) return installed;

    const config = this.opts.getConfig();
    if (!config.providers.includes(packageName)) this.opts.saveConfig({ ...config, providers: [...config.providers, packageName] });

    // Node caches imported modules: a new version of an already loaded provider needs a restart.
    if (wasLoaded) return { ok: true, ...(wasLoaded.id !== undefined && { id: wasLoaded.id }), note: "Reinstalled: restart the app to load the new version." };

    const [loaded] = await this.opts.load(packageName);
    if (!loaded) return { ok: false, error: "installed, but the app couldn't load it" };
    const added = this.opts.host.addLoaded(loaded);
    if (!added.ok) return added;
    if (loaded.status === "failed") return { ok: false, error: `installed, but it failed to load: ${loaded.error}` };
    return { ok: true, id: loaded.provider.manifest.id };
  }
}
