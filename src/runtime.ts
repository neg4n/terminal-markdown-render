import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";

// pixel writes this file once its patched Electron build is downloaded and verified.
const MARKER = path.join("electron", "dist", ".zenbu-electron-sha256");
// With a target, pixel's script downloads the runtime alone. Without one it also looks for newer type definitions.
const TARGET = `${process.platform}-${process.arch}`;

export function pixelDirectory(): string {
  return path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
}

export function runtimeInstalled(pixelDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.PIXEL_ELECTRON_APP) || fs.existsSync(path.join(pixelDir, MARKER));
}

// pixel has no install script since 0.6: nothing is downloaded until this runs.
function downloadScript(pixelDir: string): string {
  return path.join(pixelDir, "scripts", "download-engine.mjs");
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function downloadCommand(pixelDir: string): string {
  return `node ${shellQuote(downloadScript(pixelDir))} ${TARGET}`;
}

export function missingRuntimeMessage(pixelDir: string): string {
  return [
    "terminal-markdown-render: the Electron build that draws the preview is not installed.",
    "Download it once with:",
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
  const result = spawnSync(process.execPath, [downloadScript(pixelDir), TARGET], { stdio: "inherit" });
  return result.status === 0 && runtimeInstalled(pixelDir);
}
