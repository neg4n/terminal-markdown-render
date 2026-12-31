import "./trackpad";

import path from "node:path";

import { app } from "@zenbu-labs/pixel/electron";

import { claimAddress, privateDirectoryProblem, removeStaleHosts } from "./host-address";
import { serveHost } from "./host-server";
import { logLine } from "./log";
import { openPane } from "./pane";
import type { PaneRequest } from "./pane-link";
import { startShared } from "./shared";

// The main script of a process that shows the panes of many CLIs, each in that CLI's terminal. Started detached,
// with no terminal of its own: <electron> dist/bootstrap.js <dist>/host.js <socket path>

const socket = process.argv[2];
if (!socket) throw new Error("usage: <electron> dist/bootstrap.js dist/host.js <socket path>");

void host(socket).catch((error: unknown) => {
  logLine(`host failed to start: ${error instanceof Error ? error.stack : String(error)}`);
  app.exit(1);
});

async function host(address: string): Promise<void> {
  const problem = privateDirectoryProblem(path.dirname(address));
  if (problem !== null) {
    logLine(`host not started: ${problem}`);
    app.exit(1);
    return;
  }
  const claim = await claimAddress(address);
  if (claim.kind === "served by another") {
    app.exit(0);
    return;
  }
  void removeStaleHosts(address).catch((error: unknown) => logLine(`removing stale hosts failed: ${String(error)}`));
  const shared = startShared();
  const hosting = serveHost<PaneRequest>({
    claim,
    signals: process,
    log: logLine,
    panes: {
      prepare: async (request) => ({ kind: "ready", prepared: request }),
      open: (request, onClosed) =>
        openPane(
          {
            file: request.file,
            authority: shared.nextAuthority(),
            terminal: { kind: "device", tty: request.tty, env: request.env },
            livesWith: request.cliPid,
            onClosed,
          },
          shared,
        ),
    },
  });
  // bootstrap.ts's handler exits at once, which would leave every pane's terminal raw on the alternate screen.
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", (error) => {
    logLine(`uncaught exception: ${error.stack ?? String(error)}`);
    hosting.fail();
  });
  void hosting.done.then((code) => app.exit(code));
}
