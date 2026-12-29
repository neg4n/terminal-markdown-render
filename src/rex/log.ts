import { logLine } from "../log";

// Rex logs what a plugin writes on stderr. When Rex is gone the write fails, and the plugin still has apps to stop.
export function log(line: string): void {
  try {
    logLine(line);
  } catch {}
}
