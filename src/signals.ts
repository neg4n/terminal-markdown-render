import type { ChildProcess } from "node:child_process";

export interface SignalSource {
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
}

interface Forwarding {
  child: ChildProcess;
  signals: readonly NodeJS.Signals[];
  source: SignalSource;
  graceMs: number;
}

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
