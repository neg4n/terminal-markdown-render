import type { BrowserWindow } from "@zenbu-labs/pixel/electron";

import { logLine } from "./log";
import { queueCalls, retryOnce, TimedOut, timeLimit } from "./queue";

export interface WindowJob<Input, Output> {
  says: { off: string; timedOut: string };
  doing: { startingUp: string; calling: string };
  open(): BrowserWindow;
  load(window: BrowserWindow): Promise<Electron.WebContents>;
  callMs: number;
  script(input: Input): string;
  read(answered: unknown, input: Input): Output;
  retriesTimedOutCall: boolean;
  lengthOf(input: Input): number;
  maxLength: number;
  skips?(input: Input): boolean;
  timedOut(input: Input): void;
}

export interface HiddenWindow<Input, Output> {
  readonly off: boolean;
  start(): void;
  call(input: Input): Promise<Output | null>;
}

interface Opened {
  window: BrowserWindow;
  ready: Promise<Electron.WebContents>;
}

// A fresh lexer sets up its GPU pipeline on its first lex, which on a software adapter takes about 8 seconds.
const START_UP_MS = 15_000;

class StartUpTimedOut extends Error {
  override name = "StartUpTimedOut";
}

export function hiddenWindow<Input, Output>(job: WindowJob<Input, Output>): HiddenWindow<Input, Output> {
  let opened: Opened | null = null;
  let off = false;
  const open = (): Opened => {
    const window = job.open();
    return { window, ready: job.load(window) };
  };
  const discard = (): void => {
    if (opened && !opened.window.isDestroyed()) opened.window.destroy();
    opened = null;
  };
  const once = async (input: Input): Promise<Output> => {
    const { ready } = (opened ??= open());
    const page = await timeLimit(() => ready, START_UP_MS, discard, job.doing.startingUp).catch((error: unknown) => {
      throw error instanceof TimedOut ? new StartUpTimedOut(error.message) : error;
    });
    const script = job.script(input);
    const call = (): Promise<unknown> => page.executeJavaScript(script);
    const answered = await timeLimit(call, job.callMs, discard, job.doing.calling);
    return job.read(answered, input);
  };
  const retries = (error: unknown): boolean =>
    !(error instanceof StartUpTimedOut) && (job.retriesTimedOutCall || !(error instanceof TimedOut));
  const queued = queueCalls<Input, Output | null>({
    run: (input) => {
      if (off || job.skips?.(input)) return Promise.resolve(null);
      return retryOnce(() => once(input), discard, retries);
    },
    lengthOf: job.lengthOf,
    maxLength: job.maxLength,
    fallback: null,
  });
  return {
    get off() {
      return off;
    },
    start() {
      if (off || opened) return;
      opened = open();
      handledByTheFirstCall(opened.ready);
    },
    async call(input) {
      try {
        return await queued(input);
      } catch (error) {
        if (error instanceof TimedOut) {
          logLine(`${job.says.timedOut}: ${error.message}`);
          job.timedOut(input);
          return null;
        }
        if (!off) logLine(`${job.says.off}: ${error instanceof StartUpTimedOut ? error.message : String(error)}`);
        off = true;
        discard();
        return null;
      }
    },
  };
}

function handledByTheFirstCall(ready: Promise<unknown>): void {
  ready.catch(() => {});
}
