import fs from "node:fs";

import type { Direction } from "@zenbu-labs/pixel/terminal";

export type Placement = { kind: "pane" } | { kind: "here" } | { kind: "invalid"; reason: string };

export function placement(
  { split, size }: { split: Direction | null; size: number | null },
  stdoutIsTerminal: boolean,
): Placement {
  if (split !== null || !stdoutIsTerminal) return { kind: "pane" };
  if (size !== null) return { kind: "invalid", reason: "--size needs --split, without it the preview takes over this pane" };
  return { kind: "here" };
}

export function fileProblem(file: string): string | null {
  const stats = existing(() => fs.statSync(file, { throwIfNoEntry: false }));
  if (stats?.isFile()) return null;
  if (stats) return `not a file: ${file}`;
  if (existing(() => fs.lstatSync(file, { throwIfNoEntry: false }))) {
    return `not a file: ${file} (a symlink to a missing target)`;
  }
  return `no such file: ${file}`;
}

// A path below a file, such as a.md/x, does not exist either: stat fails with ENOTDIR instead of ENOENT.
function existing(stat: () => fs.Stats | undefined): fs.Stats | undefined {
  try {
    return stat();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOTDIR") return undefined;
    throw error;
  }
}
