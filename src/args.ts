import fs from "node:fs";
import path from "node:path";

import type { Direction } from "@zenbu-labs/pixel/terminal";

const DIRECTIONS: readonly Direction[] = ["right", "left", "down", "up"];

export interface PreviewOptions {
  file: string;
  split: Direction | null;
  size: number | null;
}

/** Throws the first thing that is wrong, and what is wrong with an option before what is wrong with the file. */
export function previewOptions(input: string, { split, size }: { split?: string; size?: string }): PreviewOptions {
  const options = { file: path.resolve(input), split: parseDirection(split), size: parseSize(size) };
  const problem = fileProblem(options.file);
  if (problem) throw new Error(problem);
  return options;
}

function parseDirection(raw: string | undefined): Direction | null {
  if (raw === undefined) return null;
  const found = DIRECTIONS.find((candidate) => candidate === raw);
  if (!found) throw new Error(`invalid --split ${raw} (right, left, down, up)`);
  return found;
}

function parseSize(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0.2 || value > 0.95) {
    throw new Error(`invalid --size ${raw} (fraction between 0.2 and 0.95)`);
  }
  return value;
}

export type Placement = { kind: "pane" } | { kind: "here" } | { kind: "invalid"; reason: string };

export function placement(
  { split, size }: { split: Direction | null; size: number | null },
  stdoutIsTerminal: boolean,
): Placement {
  if (split !== null || !stdoutIsTerminal) return { kind: "pane" };
  if (size !== null) return { kind: "invalid", reason: "--size needs --split, without it the preview takes over this pane" };
  return { kind: "here" };
}

function fileProblem(file: string): string | null {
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
