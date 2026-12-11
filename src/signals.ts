import type { ChildProcess } from "node:child_process";

export interface SignalSource {
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
}

interface Forwarding {
  child: ChildProcess;
  signals: readonly NodeJS.Signals[];
  // Where the signals arrive: the process itself, outside tests.
  source: SignalSource;
  // How long a child gets to exit after the first forwarded signal.
  graceMs: number;
}

// Passes each of `signals` on to `child`. A child that is still running `graceMs` after the first one, or when a
// second one arrives, gets SIGKILL, so a child that ignores the signal cannot leave this process waiting for good.
// The timer alone does not keep the process running.
export function forwardSignals({ child, signals, source, graceMs }: Forwarding): void {
  let timer: NodeJS.Timeout | undefined;
  const kill = (): void => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  child.once("exit", () => clearTimeout(timer));
  for (const signal of signals) {
    source.on(signal, () => {
      if (timer !== undefined) {
        kill();
        return;
      }
      child.kill(signal);
      timer = setTimeout(kill, graceMs);
      timer.unref();
    });
  }
}
