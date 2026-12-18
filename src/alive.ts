export const CLI_PID_ENV = "TERMINAL_MARKDOWN_RENDER_CLI_PID";

export function parsePid(raw: string | undefined): number | null {
  const pid = Number(raw);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export function whenAnyExits(pids: readonly number[], onGone: () => void, everyMs = 1000): () => void {
  const timer = setInterval(() => {
    if (pids.every(isAlive)) return;
    clearInterval(timer);
    onGone();
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
