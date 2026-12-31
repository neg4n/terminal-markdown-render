import fs from "node:fs";
import path from "node:path";

// Imported for its effect too: it makes pixel run its web views in this process, where pane.ts reaches their webContents.
import { app } from "@zenbu-labs/pixel/electron";

import { logLine } from "./log";

// What runs first in every Electron process: <electron> dist/bootstrap.js <dist/app.js or dist/host.js> <arguments>
// pixel's own dist/bootstrap.js runs only pixel's browser host since 0.6, no script of an app. terminal-browser, pixel's
// largest app, starts Electron on its own main script in the same way.

const NAME = "terminal-markdown-render";
const HEADLESS_SWITCH = /^--(ozone-platform|screen-info)=/;

const entry = process.argv[2];
if (!entry) throw new Error("usage: <electron> dist/bootstrap.js <script> [arguments]");

process.on("uncaughtException", (error) => {
  logLine(`uncaught exception: ${error.stack ?? String(error)}`);
  app.exit(1);
});
process.on("unhandledRejection", (reason) => {
  logLine(`unhandled rejection: ${reason instanceof Error ? reason.stack : String(reason)}`);
});

app.setName(NAME);
app.on("window-all-closed", () => {});
// A preview is never a visible window, so Chromium would slow its page and timers down.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-features", "FedCm");
if (process.env.PIXEL_DISABLE_GPU === "1") app.commandLine.appendSwitch("disable-gpu");
if (process.env.PIXEL_MOCK_KEYCHAIN === "1") app.commandLine.appendSwitch("use-mock-keychain");
try {
  const logs = app.getPath("logs");
  fs.mkdirSync(logs, { recursive: true });
  app.commandLine.appendSwitch("enable-logging", "file");
  app.commandLine.appendSwitch("log-file", path.join(logs, "chromium.log"));
} catch {}

void app.whenReady().then(() => {
  if (process.platform === "darwin") app.dock?.hide();
  const script = path.resolve(entry);
  process.argv = [process.argv[0] ?? "", script, ...process.argv.slice(3).filter((arg) => !HEADLESS_SWITCH.test(arg))];
  require(script);
}).catch((error: unknown) => {
  logLine(error instanceof Error ? (error.stack ?? error.message) : String(error));
  app.exit(1);
});
