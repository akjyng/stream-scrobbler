# 0025 — Windows desktop app with a tray icon

**Status:** Accepted

## Context
Running the app from a terminal is a barrier, and it should stay out of the way while a stream
plays. It also needs an obvious place to open the songs waiting to be scrobbled.

## Options
1. **Electron**, running the existing app inside its main process.
2. A small native tray program that starts the Node app. Light, but users still install Node,
   and the two processes need supervising.
3. Tauri. Small downloads, but adds Rust, and the Node app would have to ship beside it.

## Decision
Option 1. The main process calls `createApp` directly, and the window shows the same local
review page. Closing the window hides it. API keys stay in a `.env` file in the data folder (since [0029](0029-api-keys-in-settings.md),
they can be entered in the app).

## Consequences
- The server, database, review page and extension protocol are unchanged; `npm start` still works.
- The download is large (about 160 MB), because it includes Chromium and Node.
- npm may not exist on the user's computer, so providers are installed by copying. Those with
  dependencies of their own are refused with a clear message.
- The program is unsigned, so Windows may warn on first run. Updates are manual.
- The page's header is the title bar. Windows draws its own minimise, maximise and close buttons
  over it, so snapping and accessibility keep working, which hand-made buttons would lose.
- The window is sandboxed, can't leave the local page, and opens other links in the browser.
