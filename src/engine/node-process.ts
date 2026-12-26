// The global `process` in the engine bundle (esbuild's inject): what the kept code and its libraries ask of it.
import { hostEnv, hostEnvOrNull } from "./host-env";
import { native, NativeError } from "./native";

type Listener = (...args: unknown[]) => void;

const listeners = new Map<string, Listener[]>();
const argv: string[] = [];
const versions: Record<string, string> = {};

interface EngineProcess {
  readonly platform: string;
  readonly argv: string[];
  readonly versions: Record<string, string>;
  readonly pid: number;
  readonly env: Readonly<Record<string, string>>;
  cwd(): string;
  nextTick(callback: (...args: unknown[]) => void, ...args: unknown[]): void;
  kill(pid: number, signal?: number | string): true;
  on(event: string, listener: Listener): EngineProcess;
  off(event: string, listener: Listener): EngineProcess;
  listeners(event: string): Listener[];
}

export const process: EngineProcess = {
  platform: "darwin",
  argv,
  versions,
  get pid(): number {
    return hostEnv().pid;
  },
  get env(): Readonly<Record<string, string>> {
    return hostEnvOrNull()?.env ?? {};
  },
  // The runtime's process has no working directory of its own here; every path the engine is given is absolute.
  cwd: (): string => "/",
  nextTick(callback: (...args: unknown[]) => void, ...args: unknown[]): void {
    queueMicrotask(() => callback(...args));
  },
  // Signal 0 only, the liveness check: alive.ts's isAlive.
  kill(pid: number, signal: number | string = "SIGTERM"): true {
    if (signal !== 0) throw new NativeError(`EPERM: the engine sends no signals (${signal} to ${pid})`);
    if (!native().sync("proc.alive", pid)) throw new NativeError(`ESRCH: no such process, kill ${pid}`);
    return true;
  },
  // The runtime owns every resource, so nothing waits for an exit event; listeners are kept and never called.
  on(event: string, listener: Listener): EngineProcess {
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    return process;
  },
  off(event: string, listener: Listener): EngineProcess {
    listeners.set(event, (listeners.get(event) ?? []).filter((kept) => kept !== listener));
    return process;
  },
  listeners: (event: string): Listener[] => [...(listeners.get(event) ?? [])],
};
