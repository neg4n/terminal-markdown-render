import fs from "node:fs";

// Electron's process.stderr does not reach pixel's log file; a direct write to fd 2 does.
export function logLine(line: string): void {
  fs.writeSync(2, `terminal-markdown-render: ${line}\n`);
}
