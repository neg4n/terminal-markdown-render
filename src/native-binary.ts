import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { forwardSignals } from "./signals";

/** One entry per package in packages/tmdr-native/npm, named by the platform and the architecture it is for. */
const TARGETS: readonly { platform: NodeJS.Platform; arch: NodeJS.Architecture; minKernel: number }[] = [
  // Darwin 24 is macOS 15.
  { platform: "darwin", arch: "arm64", minKernel: 24 },
  { platform: "linux", arch: "x64", minKernel: 5 },
];

const LET_IT_PICK = "Without --renderer native and TMDR_RENDERER, tmdr picks a renderer that works here.";

const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGTERM", "SIGHUP", "SIGINT"];
const KILL_AFTER_MS = 3000;

/** What decides whether the native renderer runs here. The functions are called only when their answer matters. */
export interface NativeHost {
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  /** The kernel's version, as os.release() gives it. */
  release: string;
  /** The binary of a native package, or null when the package is not installed. */
  installedBinary(name: string): string | null;
  /** Why the binary cannot draw here, or null. */
  startProblem(binary: string): string | null;
}

export type Native = { kind: "ready"; binary: string } | { kind: "unavailable"; reason: string };

export function findNative(host: NativeHost): Native {
  const { platform, arch, release } = host;
  const target = TARGETS.find((candidate) => candidate.platform === platform && candidate.arch === arch);
  if (!target || Number.parseInt(release, 10) < target.minKernel) {
    return unavailable(
      "the native renderer needs a Mac with Apple silicon, macOS 15 or later and an arm64 Node, or an x64 Linux with kernel 5 or later.",
    );
  }
  const name = `tmdr-native-${platform}-${arch}`;
  const binary = host.installedBinary(name);
  if (binary === null) {
    return unavailable(
      `the native renderer is not installed: ${name} is missing.\nIt is an optional dependency. Install terminal-markdown-render again with optional dependencies on.${platform === "linux" ? " A Linux with musl instead of glibc, such as Alpine, has no native renderer." : ""}`,
    );
  }
  // WebKit is a part of macOS, so only a Linux can lack something.
  const problem = platform === "linux" ? host.startProblem(binary) : null;
  return problem === null ? { kind: "ready", binary } : unavailable(problem);
}

function unavailable(reason: string): Native {
  return { kind: "unavailable", reason: `${reason}\n${LET_IT_PICK}` };
}

export async function runNative(binary: string, args: readonly string[]): Promise<number> {
  // Node 22.15 and later can become the binary, so no Node process waits beside it and signals reach it directly.
  if (process.execve) process.execve(binary, [binary, ...args], process.env);
  const child = spawn(binary, args, { stdio: "inherit" });
  forwardSignals({ child, signals: FORWARDED_SIGNALS, source: process, graceMs: KILL_AFTER_MS });
  return new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? 128 + (signal ? os.constants.signals[signal] : 0)));
  });
}

/**
 * On Linux the binary uses the system's WebKit, which may be missing or too old, and WebKit needs bubblewrap, which may
 * be missing or forbidden. The dynamic linker finds the first before main, and --can-draw answers the second.
 */
export function startProblem(binary: string): string | null {
  const { status, signal, stderr, error } = spawnSync(binary, ["--can-draw"], { encoding: "utf8" });
  if (status === 0) return null;
  const said = (error?.message ?? stderr).trim();
  // The binary's own message is whole.
  const own = /^terminal-markdown-render: (.+)$/s.exec(said)?.[1];
  if (own) return own;
  const what = said.split("\n")[0] || `it ended with ${signal ?? `code ${status}`}`;
  return `the native renderer cannot start on this system: ${what}\nIt needs WPE WebKit 2.54 or later and bubblewrap, for example wpewebkit and bubblewrap on Arch.`;
}

export function installedBinary(name: string): string | null {
  let binary: string;
  try {
    binary = path.join(path.dirname(require.resolve(`${name}/package.json`)), "tmdr");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND") return null;
    throw error;
  }
  // A checkout has the package without its binary, and Node aborts when execve finds nothing to run.
  try {
    fs.accessSync(binary, fs.constants.X_OK);
    return binary;
  } catch {
    return null;
  }
}
