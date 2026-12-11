import fs from "node:fs";
import path from "node:path";

const MARKDOWN_EXTENSION = /\.(md|markdown|mdown|mkdn|mkd|mdx)$/i;

export function hasMarkdownExtension(target: string): boolean {
  return MARKDOWN_EXTENSION.test(target);
}

// Decodes the path of an md: URL. A malformed percent escape, as in 100%.md, or an escaped NUL, which no file name
// holds, names no file, so it gives null.
export function decodePath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  return decoded.includes("\0") ? null : decoded;
}

// On GitHub a root-relative link such as /LICENSE points at the repository root. A path that exists as given
// wins; otherwise the same path under the repository that holds the shown document, when it exists there.
export function resolveLocal(target: string, shown: string): string {
  if (fs.existsSync(target)) return target;
  const root = repositoryRoot(path.dirname(shown));
  if (root === null) return target;
  const candidate = path.join(root, target);
  // As on GitHub, `..` cannot climb out of the repository.
  if (!isInside(root, candidate)) return target;
  return fs.existsSync(candidate) ? candidate : target;
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// The nearest directory with a .git entry: a directory in a clone, a file in a worktree or a submodule.
function repositoryRoot(dir: string): string | null {
  for (let current = dir; ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, ".git"))) return current;
    if (path.dirname(current) === current) return null;
  }
}
