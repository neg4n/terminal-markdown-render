import fs from "node:fs";

import type { Direction } from "@zenbu-labs/pixel/terminal";

export type Placement = { kind: "pane" } | { kind: "here" } | { kind: "invalid"; reason: string };

// With --split, or when stdout is not a terminal, the preview opens in a new pane. Otherwise it takes over the
// current pane, which has no split for --size to set.
export function placement(
  { split, size }: { split: Direction | null; size: number | null },
  stdoutIsTerminal: boolean,
): Placement {
  if (split !== null || !stdoutIsTerminal) return { kind: "pane" };
  if (size !== null) return { kind: "invalid", reason: "--size needs --split, without it the preview takes over this pane" };
  return { kind: "here" };
}

// Why file cannot be previewed, or null when it can.
export function fileProblem(file: string): string | null {
  const stats = fs.statSync(file, { throwIfNoEntry: false });
  if (stats?.isFile()) return null;
  if (stats) return `not a file: ${file}`;
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return `not a file: ${file} (a symlink to a missing target)`;
  return `no such file: ${file}`;
}
