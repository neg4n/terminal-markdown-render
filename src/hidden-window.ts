import { logLine } from "./log";
import { queueCalls, retryOnce, TimedOut, timeLimit } from "./queue";

// A hidden page that runs scripts: an Electron BrowserWindow in the Electron app, a worker view of the native runtime
// in the engine.
export interface WindowPort {
  // Starts opening a window. ready resolves once its page can run scripts, and rejects when it cannot start.
  open(): OpenedWindow;
}

export interface OpenedWindow {
  readonly ready: Promise<ScriptRunner>;
  // Idempotent. Closes the window, open or still starting.
  close(): void;
}

export interface ScriptRunner {
  // Resolves with the script's value, a promise's value once it settles.
  run(script: string): Promise<unknown>;
}

export interface WindowJob<Input, Output> {
  says: { off: string; timedOut: string };
  doing: { startingUp: string; calling: string };
  window: WindowPort;
  startUpMs: number;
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

class StartUpTimedOut extends Error {
  override name = "StartUpTimedOut";
}

export function hiddenWindow<Input, Output>(job: WindowJob<Input, Output>): HiddenWindow<Input, Output> {
  let opened: OpenedWindow | null = null;
  let off = false;
  const open = (): OpenedWindow => job.window.open();
  const discard = (): void => {
    opened?.close();
    opened = null;
  };
  const once = async (input: Input): Promise<Output> => {
    const { ready } = (opened ??= open());
    const startingUp = timeLimit(() => ready, job.startUpMs, discard, job.doing.startingUp);
    const page = await startingUp.catch((error: unknown) => {
      throw error instanceof TimedOut ? new StartUpTimedOut(error.message) : error;
    });
    const script = job.script(input);
    const call = (): Promise<unknown> => page.run(script);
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
    // Called for every new pane: one window that failed must not leave every later preview of a shared host without.
    start() {
      if (opened) return;
      off = false;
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
