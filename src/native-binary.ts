import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { forwardSignals } from "./signals";

export const NATIVE_PACKAGE = "terminal-markdown-render-darwin-arm64";

const MACOS_15_DARWIN = 24;
const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGTERM", "SIGHUP", "SIGINT"];
const KILL_AFTER_MS = 3000;

export interface Host {
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  /** The kernel's version, as os.release() gives it. */
  release: string;
}

export function hostProblem({ platform, arch, release }: Host): string | null {
  if (platform === "darwin" && arch === "arm64" && Number.parseInt(release, 10) >= MACOS_15_DARWIN) return null;
  return "the native renderer needs a Mac with Apple silicon, macOS 15 or later and an arm64 Node.\nRun it without --renderer native and TMDR_RENDERER to use the default renderer.";
}

export async function runNative(args: readonly string[]): Promise<number> {
  const problem = hostProblem({ platform: process.platform, arch: process.arch, release: os.release() });
  if (problem) throw new Error(problem);
  const binary = path.join(path.dirname(nativeManifest()), "tmdr");
  // Node 22.15 and later can become the binary, so no Node process waits beside it and signals reach it directly.
  if (process.execve) process.execve(binary, [binary, ...args], process.env);
  const child = spawn(binary, args, { stdio: "inherit" });
  forwardSignals({ child, signals: FORWARDED_SIGNALS, source: process, graceMs: KILL_AFTER_MS });
  return new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? 128 + (signal ? os.constants.signals[signal] : 0)));
  });
}

function nativeManifest(): string {
  try {
    return require.resolve(`${NATIVE_PACKAGE}/package.json`);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND")) throw error;
    throw new Error(
      `the native renderer is not installed: ${NATIVE_PACKAGE} is missing.\nIt is an optional dependency. Install terminal-markdown-render again with optional dependencies on.`,
    );
  }
}
