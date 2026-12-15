import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";

// pixel writes this file once its patched Electron build is downloaded and verified.
const MARKER = path.join("electron", "dist", ".zenbu-electron-sha256");

export function pixelDirectory(): string {
  return path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
}

export function runtimeInstalled(pixelDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.PIXEL_ELECTRON_APP) || fs.existsSync(path.join(pixelDir, MARKER));
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function downloadCommand(pixelDir: string): string {
  return `node ${shellQuote(path.join(pixelDir, "scripts", "postinstall.mjs"))}`;
}

// npm 12 and pnpm skip a dependency's install script unless it is allowed, and npx keeps
// reusing an install made that way, so the one fix that always works is running the script.
export function missingRuntimeMessage(pixelDir: string): string {
  return [
    "terminal-markdown-render: the Electron build that draws the preview is not installed.",
    "Your package manager skipped the install script of @zenbu-labs/pixel, which downloads it.",
    "npm 12 and pnpm skip install scripts unless you allow them. Download it once with:",
    "",
    `  ${downloadCommand(pixelDir)}`,
    "",
  ].join("\n");
}

// Returns true once the runtime is there. Asks before downloading, and only in a terminal.
export async function ensureRuntime(pixelDir = pixelDirectory()): Promise<boolean> {
  if (runtimeInstalled(pixelDir)) return true;
  process.stderr.write(missingRuntimeMessage(pixelDir));
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  const prompt = readline.createInterface({ input: process.stdin, output: process.stderr });
  const answer = await prompt.question("Download it now? [y/N] ");
  prompt.close();
  if (!/^y(es)?$/i.test(answer.trim())) return false;
  const script = path.join(pixelDir, "scripts", "postinstall.mjs");
  const result = spawnSync(process.execPath, [script], { stdio: "inherit" });
  return result.status === 0 && runtimeInstalled(pixelDir);
}
