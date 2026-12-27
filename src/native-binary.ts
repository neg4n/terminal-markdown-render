import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { forwardSignals } from "./signals";

/** One entry per package in packages/tmdr-native/npm, named by the platform and the architecture it is for. */
const TARGETS: readonly { platform: NodeJS.Platform; arch: NodeJS.Architecture; minKernel: number }[] = [
  // Darwin 24 is macOS 15.
  { platform: "darwin", arch: "arm64", minKernel: 24 },
  { platform: "linux", arch: "x64", minKernel: 5 },
];

const USE_DEFAULT = "Run it without --renderer native and TMDR_RENDERER to use the default renderer.";

const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGTERM", "SIGHUP", "SIGINT"];
const KILL_AFTER_MS = 3000;

export interface Host {
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  /** The kernel's version, as os.release() gives it. */
  release: string;
}

export type NativePackage = { kind: "supported"; name: string } | { kind: "unsupported"; reason: string };

export function nativePackage({ platform, arch, release }: Host): NativePackage {
  const target = TARGETS.find((candidate) => candidate.platform === platform && candidate.arch === arch);
  if (target && Number.parseInt(release, 10) >= target.minKernel) {
    return { kind: "supported", name: `tmdr-native-${platform}-${arch}` };
  }
  return {
    kind: "unsupported",
    reason:
      `the native renderer needs a Mac with Apple silicon, macOS 15 or later and an arm64 Node, or an x64 Linux with kernel 5 or later.\n${USE_DEFAULT}`,
  };
}

export async function runNative(args: readonly string[]): Promise<number> {
  const found = nativePackage({ platform: process.platform, arch: process.arch, release: os.release() });
  if (found.kind === "unsupported") throw new Error(found.reason);
  const binary = path.join(path.dirname(manifestOf(found.name)), "tmdr");
  if (process.platform === "linux") checkLibraries(binary);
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
 * On Linux the binary uses the system's WebKit, which may be missing or too old. The dynamic linker finds out before
 * main, so any run tells, and the one that matters is still to come.
 */
export function checkLibraries(binary: string): void {
  const { status, stderr, error } = spawnSync(binary, ["--help"], { encoding: "utf8" });
  if (status === 0) return;
  const said = (error?.message ?? stderr).trim().split("\n")[0] ?? "";
  throw new Error(
    `the native renderer cannot start on this system: ${said}\nIt needs WPE WebKit 2.54 or later and bubblewrap, for example wpewebkit and bubblewrap on Arch.\n${USE_DEFAULT}`,
  );
}

function manifestOf(name: string): string {
  try {
    return require.resolve(`${name}/package.json`);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND")) throw error;
    throw new Error(
      `the native renderer is not installed: ${name} is missing.\nIt is an optional dependency. Install terminal-markdown-render again with optional dependencies on.${process.platform === "linux" ? " A Linux with musl instead of glibc, such as Alpine, has no native renderer." : ""}`,
    );
  }
}
