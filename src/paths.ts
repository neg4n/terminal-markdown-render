import fs from "node:fs";
import path from "node:path";

const MARKDOWN_EXTENSION = /\.(md|markdown|mdown|mkdn|mkd|mdx)$/i;

export function hasMarkdownExtension(target: string): boolean {
  return MARKDOWN_EXTENSION.test(target);
}

export function decodePath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  return decoded.includes("\0") ? null : decoded;
}

export function resolveLocal(target: string, shown: string): string {
  if (fs.existsSync(target)) return target;
  const root = repositoryRoot(path.dirname(shown));
  if (root === null) return target;
  const candidate = path.join(root, target);
  if (!isInside(root, candidate)) return target;
  return fs.existsSync(candidate) ? candidate : target;
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function repositoryRoot(dir: string): string | null {
  for (let current = dir; ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, ".git"))) return current;
    if (path.dirname(current) === current) return null;
  }
}
