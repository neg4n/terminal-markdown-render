import { exitCodeFor, STOP_SIGNALS } from "./close-reason";
import type { CloseReason, StopSignal } from "./close-reason";
import type { Claimed } from "./host-address";
import { servePanes } from "./pane-link";
import type { PaneReport, PaneRequest, Ready, Refusal } from "./pane-link";
import { LAUNCHER_ONLY } from "./share";
import type { SignalSource } from "./signals";

// The life of a process that shows panes for other processes' terminals: which panes it shows, how each is stopped
// and reported, and when the process goes. It lingers with no pane (from start-up too, so a host whose CLI died before
// asking goes away), retires when another process took its address, and on a stop signal or a failure stops every
// pane and goes.

export interface HostedPane {
  resized(): void;
  stop(code: number): void;
}

export interface PaneHost<Prepared> {
  prepare(request: PaneRequest): Promise<Ready<Prepared> | Refusal>;
  // Takes the terminal, or throws having left it untouched.
  open(prepared: Prepared, onClosed: (code: number) => void): HostedPane;
}

export interface HostOptions<Prepared> {
  readonly claim: Claimed;
  readonly panes: PaneHost<Prepared>;
  // Subscribed before the first pane opens, so these listeners run before the ones pixel adds with its first root.
  readonly signals: SignalSource;
  log(line: string): void;
  readonly lingerMs?: number;
  readonly checkEveryMs?: number;
  readonly leaveWithinMs?: number;
}

export interface Hosting {
  fail(): void;
  // The code the process exits with, once every pane has reported or the time to leave is up.
  readonly done: Promise<number>;
}

const LINGER_MS = 30_000;
const CHECK_EVERY_MS = 5_000;
const LEAVE_WITHIN_MS = 500;
const CLOSING = "the process is closing";

type Going =
  | { kind: "serving" }
  | { kind: "retiring" }
  | { kind: "leaving"; reason: CloseReason }
  | { kind: "gone" };

export function serveHost<Prepared>({
  claim,
  panes,
  signals,
  log,
  lingerMs = LINGER_MS,
  checkEveryMs = CHECK_EVERY_MS,
  leaveWithinMs = LEAVE_WITHIN_MS,
}: HostOptions<Prepared>): Hosting {
  const shown = new Set<HostedPane>();
  let going: Going = { kind: "serving" };
  let exit: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => (exit = resolve));
  let linger = setTimeout(() => finish(0), lingerMs);
  let leaveBy: NodeJS.Timeout | undefined;
  const check = setInterval(() => {
    if (!claim.stillOurs()) retire();
  }, checkEveryMs);

  for (const signal of STOP_SIGNALS) signals.on(signal, () => stop(signal));

  const service = servePanes(claim.server, {
    // A CLI never sends these, sharingFor runs it alone; pixel would act on them for the pane.
    async prepare(request) {
      const launchOnly = LAUNCHER_ONLY.find((name) => request.env[name] !== undefined);
      if (launchOnly !== undefined) return { kind: "refused", because: `${launchOnly} is set` };
      return panes.prepare(request);
    },
    open(prepared, report) {
      if (going.kind !== "serving") return { kind: "refused", because: CLOSING };
      let pane: HostedPane;
      try {
        pane = panes.open(prepared, (code) => left(pane, code, report));
      } catch (error) {
        return { kind: "refused", because: error instanceof Error ? error.message : String(error) };
      }
      shown.add(pane);
      clearTimeout(linger);
      return {
        kind: "opened",
        pane: { resized: () => pane.resized(), stop: (reason) => pane.stop(exitCodeFor(reason)) },
      };
    },
  });

  function left(pane: HostedPane, code: number, report: PaneReport): void {
    shown.delete(pane);
    if (going.kind === "leaving" && going.reason.kind === "host-failing") report.moved();
    else report.closed(code);
    if (going.kind === "serving" && !claim.stillOurs()) return retire();
    if (shown.size > 0) return;
    if (going.kind === "serving") linger = setTimeout(() => finish(0), lingerMs);
    else if (going.kind === "retiring") finish(0);
    else if (going.kind === "leaving") finish(exitCodeFor(going.reason));
  }

  function retire(): void {
    if (going.kind !== "serving") return;
    going = { kind: "retiring" };
    letGo();
    if (shown.size === 0) finish(0);
  }

  function stop(signal: StopSignal): void {
    if (going.kind === "serving" || going.kind === "retiring") leave({ kind: "signal", signal });
  }

  function leave(reason: CloseReason): void {
    going = { kind: "leaving", reason };
    letGo();
    const code = exitCodeFor(reason);
    for (const pane of [...shown]) {
      // One pane that cannot stop must not keep the others' terminals raw.
      try {
        pane.stop(code);
      } catch (error) {
        log(`stopping a pane failed: ${error instanceof Error ? error.stack : String(error)}`);
      }
    }
    clearTimeout(leaveBy);
    if (shown.size === 0) finish(code);
    else leaveBy = setTimeout(() => finish(code), leaveWithinMs);
  }

  function letGo(): void {
    clearTimeout(linger);
    clearInterval(check);
    claim.release();
    service.refuseWaiting(CLOSING);
  }

  function finish(code: number): void {
    if (going.kind === "gone") return;
    going = { kind: "gone" };
    letGo();
    clearTimeout(leaveBy);
    exit(code);
  }

  return {
    fail() {
      if (going.kind === "gone" || (going.kind === "leaving" && going.reason.kind === "host-failing")) return;
      leave({ kind: "host-failing" });
    },
    done,
  };
}
