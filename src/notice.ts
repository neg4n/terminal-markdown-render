import fs from "node:fs";
import path from "node:path";

import { NestingTooDeep } from "./nesting";
import type { PageColors } from "./render";

// The page shown instead of a document that cannot be shown: the file's name, its full path, and why.
export function noticePage(file: string, reason: string, colors: PageColors): string {
  const name = escapeHtml(path.basename(file));
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${name}</title>
<style>
  html, body { margin: 0; background: ${colors.bg}; color: ${colors.fg}; }
  body { font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; padding: 28px 36px; }
  h1 { font-size: 1.35em; font-weight: 600; margin: 0 0 0.5em; }
  p { margin: 0 0 0.5em; } .path { color: ${colors.muted}; overflow-wrap: anywhere; }
</style></head>
<body><h1>${name}</h1><p>${escapeHtml(reason)}</p><p class="path">${escapeHtml(file)}</p></body></html>`;
}

export interface Notice {
  status: number;
  reason: string;
}

export const NOT_FOUND: Notice = { status: 404, reason: "The file does not exist." };

const NOT_REGULAR: Notice = { status: 403, reason: "This is not a regular file." };

// The largest Markdown file the preview reads.
export const MAX_MARKDOWN_BYTES = 32 * 1024 * 1024;

// Why a file cannot be served, or null when it can. Only a regular file of at most `maxBytes` is read: a device,
// such as a link to /dev/zero, or a pipe would be read without end or never answer.
export async function servingProblem(file: string, maxBytes: number): Promise<Notice | null> {
  const checked = await servingStats(file, maxBytes);
  return checked.kind === "problem" ? checked.notice : null;
}

// The stats of a file that can be served, or why it cannot; see servingProblem.
export async function servingStats(
  file: string,
  maxBytes: number,
): Promise<{ kind: "stats"; stats: fs.Stats } | { kind: "problem"; notice: Notice }> {
  let stats: fs.Stats;
  try {
    stats = await fs.promises.stat(file);
  } catch (error) {
    return { kind: "problem", notice: readFailure(error) };
  }
  if (!stats.isFile()) return { kind: "problem", notice: NOT_REGULAR };
  if (stats.size > maxBytes) {
    const reason = `The file is too large to preview: over ${maxBytes / (1024 * 1024)} MiB.`;
    return { kind: "problem", notice: { status: 413, reason } };
  }
  return { kind: "stats", stats };
}

export function readFailure(error: unknown): Notice {
  const code = error instanceof Error && "code" in error ? error.code : null;
  // A path below a file, such as a.md/x, fails with ENOTDIR.
  if (code === "ENOENT" || code === "ENOTDIR") return NOT_FOUND;
  if (code === "EACCES" || code === "EPERM") return { status: 403, reason: "Permission to read the file is denied." };
  if (code === "EISDIR") return { status: 500, reason: "This is a directory, not a file." };
  return { status: 500, reason: `The file could not be read: ${errorMessage(error)}` };
}

export function renderFailure(error: unknown): Notice {
  if (error instanceof NestingTooDeep) return { status: 500, reason: "The document is nested too deeply to preview." };
  return { status: 500, reason: `The file could not be rendered: ${errorMessage(error)}` };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
