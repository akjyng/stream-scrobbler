/**
 * Desktop app: runs the local app in the background with a tray icon, and shows the review
 * page in a window. Closing the window leaves it running; Quit is in the tray menu.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { app, BrowserWindow, clipboard, dialog, Menu, nativeTheme, shell, Tray, type MenuItemConstructorOptions } from "electron";
import { loadConfig } from "../app/config.js";
import { createApp, type App } from "../app/create-app.js";
import { RELEASES_URL } from "../app/update-check.js";
import { copyLocalProvider } from "../app/providers/installer.js";
import { trayItems, trayTooltip, type TrayAction, type TrayState } from "./tray-model.js";

const NAME = "Livestream Scrobbler";
const HERE = fileURLToPath(new URL(".", import.meta.url));
const ICON = join(HERE, "icon.ico");
const HIDDEN_FLAG = "--hidden";
const LOGIN_ARGS = [HIDDEN_FLAG];
const TOOLTIP_MS = 10_000;
const CLOSE_HINT_KEY = "desktop.closeHintShown";

let local: App | undefined;
let baseUrl = "";
let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;

const dataDir = process.env.SCROBBLER_DATA_DIR ?? join(app.getPath("userData"), "data");
/** Optional: keys can also be given in a file, which wins over the settings page. */
const keysFile = join(dataDir, ".env");
const logFile = join(dataDir, "app.log");

function log(level: string, message: string): void {
  if (level === "debug") return;
  try {
    appendFileSync(logFile, `${new Date().toISOString()} ${level.toUpperCase()} ${message}\n`);
  } catch {
    // Logging must never stop the app.
  }
}

/** The window buttons, drawn over the page's header. Colours match --bar, --bg and --fg in style.css. */
const titleBar = () => (nativeTheme.shouldUseDarkColors ? { color: "#1f1f1f", symbolColor: "#e8e8e8" } : { color: "#f3f3f5", symbolColor: "#1d1d1f" });
const background = () => (nativeTheme.shouldUseDarkColors ? "#161616" : "#ffffff");

/** Only web links leave the app, and only to the user's own browser. */
function openExternally(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

function showWindow(list?: "pending" | "approved" | "settings"): void {
  // The changing query forces a full load: the page reads the list from the address on start.
  const url = list === undefined ? `${baseUrl}/` : `${baseUrl}/?opened=${String(Date.now())}#${list}`;
  if (window) {
    if (list !== undefined) void window.loadURL(url);
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return;
  }
  window = new BrowserWindow({
    width: 900,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    title: NAME,
    icon: ICON,
    backgroundColor: background(),
    titleBarStyle: "hidden",
    titleBarOverlay: { ...titleBar(), height: 47 },
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    openExternally(target);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, target) => {
    if (new URL(target).origin === baseUrl) return;
    event.preventDefault();
    openExternally(target);
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, done) => {
    done(false);
  });
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    window?.hide();
    if (local && local.repo.getKv(CLOSE_HINT_KEY) === undefined) {
      local.repo.setKv(CLOSE_HINT_KEY, "1");
      tray?.displayBalloon({ title: NAME, content: "Still running here. Right-click the icon for your songs, or to quit.", iconType: "info" });
    }
  });
  // Hiding can be bypassed (the page closing itself, a crash): make a new window next time.
  window.on("closed", () => {
    window = undefined;
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    log("error", `the window's page stopped: ${details.reason}`);
  });
  void window.loadURL(url);
}

/** Start with Windows, hidden in the tray. False too when turned off in Task Manager. */
const startup = {
  isEnabled: () => {
    const login = app.getLoginItemSettings({ args: LOGIN_ARGS });
    return login.openAtLogin && login.executableWillLaunchAtLogin;
  },
  setEnabled: (on: boolean) => { app.setLoginItemSettings({ openAtLogin: on, args: LOGIN_ARGS }); },
};

function state(running: App): TrayState {
  const status = running.host.status();
  return {
    pending: running.repo.listPlays({ filter: "pending", limit: 1000 }).length,
    approved: running.repo.listPlays({ filter: "approved", limit: 1000 }).length,
    provider: { active: status.active, state: status.limit && status.limit.until !== null ? "request limit reached" : status.state },
    lastfmConnected: running.lastfm.status().connected,
    openAtLogin: startup.isEnabled(),
    update: running.updates.status().latest,
  };
}

function run(action: TrayAction): void {
  switch (action) {
    case "open-pending":
      showWindow("pending");
      break;
    case "open-approved":
      showWindow("approved");
      break;
    case "copy-token":
      if (local) void clipboard.writeText(local.pairingToken);
      break;
    case "open-release":
      openExternally(RELEASES_URL);
      break;
    case "open-settings":
      showWindow("settings");
      break;
    case "open-data":
      void shell.openPath(dataDir);
      break;
    case "restart":
      app.relaunch();
      app.quit();
      break;
    case "quit":
      app.quit();
      break;
  }
}

function trayMenu(running: App): MenuItemConstructorOptions[] {
  return trayItems(state(running)).map((item): MenuItemConstructorOptions => {
    switch (item.kind) {
      case "separator":
        return { type: "separator" };
      case "info":
        return { label: item.label, enabled: false };
      case "action":
        return { label: item.label, click: () => { run(item.id); } };
      case "toggle":
        return {
          type: "checkbox",
          label: item.label,
          checked: item.checked,
          click: (clicked) => { startup.setEnabled(clicked.checked); },
        };
    }
  });
}

async function start(): Promise<void> {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(logFile, "");
  const keys = existsSync(keysFile) ? parseEnv(readFileSync(keysFile, "utf8")) : {};
  const env = { ...keys, ...process.env, SCROBBLER_DATA_DIR: dataDir };
  const running = await createApp(loadConfig(env), {
    env,
    fetch,
    log,
    uiDir: join(HERE, "ui"),
    startup,
    installProvider: copyLocalProvider,
    importBundled: (name) =>
      name === "@stream-scrobbler/provider-audd" ? import("@stream-scrobbler/provider-audd") : Promise.reject(new Error(`${name} isn't part of the desktop app`)),
  });
  local = running;
  baseUrl = await running.listen();
  log("info", `listening on ${baseUrl}`);

  tray = new Tray(ICON);
  const updateTooltip = () => tray?.setToolTip(trayTooltip(state(running)));
  updateTooltip();
  setInterval(updateTooltip, TOOLTIP_MS);
  tray.on("click", () => { showWindow(); });
  // Built on each click so the counts are current.
  tray.on("right-click", () => { tray?.popUpContextMenu(Menu.buildFromTemplate(trayMenu(running))); });

  if (!process.argv.includes(HIDDEN_FLAG)) showWindow();
}

function startProblem(e: unknown): string {
  if ((e as { code?: unknown } | null)?.code === "EADDRINUSE") {
    return "Another program is using this app's port. If you also run Livestream Scrobbler from a terminal, stop that one first.";
  }
  return e instanceof Error ? e.message : String(e);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  Menu.setApplicationMenu(null);
  nativeTheme.on("updated", () => {
    window?.setTitleBarOverlay(titleBar());
    window?.setBackgroundColor(background());
  });
  app.setAppUserModelId("akjyng.livestream-scrobbler");
  app.on("second-instance", () => {
    if (local) showWindow();
  });
  // Stay in the tray when the window is closed.
  app.on("window-all-closed", () => undefined);
  app.on("before-quit", (event) => {
    quitting = true;
    const closing = local;
    if (!closing) return;
    // Finish writing before exiting, then quit again with nothing left to close.
    event.preventDefault();
    local = undefined;
    log("info", "quitting");
    tray?.destroy();
    closing.close().then(
      () => { app.quit(); },
      (e: unknown) => {
        log("error", `shutdown failed: ${e instanceof Error ? e.message : String(e)}`);
        app.exit(1);
      },
    );
  });
  app.whenReady().then(start).catch((e: unknown) => {
    log("error", startProblem(e));
    dialog.showErrorBox(`${NAME} couldn't start`, startProblem(e));
    app.exit(1);
  });
}
