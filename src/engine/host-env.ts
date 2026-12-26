import type { Boot } from "./protocol";

// What Node's process and os report about the host, taken from the runtime's Boot answer.
export interface HostEnv {
  readonly pid: number;
  readonly home: string;
  readonly tmpdir: string;
  readonly env: Readonly<Record<string, string>>;
}

let current: HostEnv | null = null;

export function setHostEnv(boot: Boot): void {
  current = {
    pid: boot.pid,
    home: boot.home,
    tmpdir: boot.tmpdir,
    env: boot.stateHome === null ? {} : { XDG_STATE_HOME: boot.stateHome },
  };
}

export function hostEnv(): HostEnv {
  if (current === null) throw new Error("the host is not known before the runtime answers ready");
  return current;
}

// Libraries read process.env as they load, before the runtime has answered: they see an empty environment.
export function hostEnvOrNull(): HostEnv | null {
  return current;
}
