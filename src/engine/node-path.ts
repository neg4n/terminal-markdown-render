// node:path in the engine bundle: Node's POSIX path functions, written again over strings. The working directory is
// "/" (see node-process.ts); the engine works with absolute paths only.

const SLASH = 47;
const DOT = 46;

export const sep = "/";
export const delimiter = ":";

function cwd(): string {
  return "/";
}

// Resolves "." and ".." segments and drops empty ones. allowAboveRoot keeps leading ".." of a relative path.
function normalizeString(path: string, allowAboveRoot: boolean): string {
  let result = "";
  let lastSegmentLength = 0;
  let lastSlash = -1;
  let dots = 0;
  let code = 0;
  for (let index = 0; index <= path.length; index += 1) {
    if (index < path.length) code = path.charCodeAt(index);
    else if (code === SLASH) break;
    else code = SLASH;
    if (code === SLASH) {
      if (lastSlash === index - 1 || dots === 1) {
        // An empty segment or ".".
      } else if (dots === 2) {
        const endsWithDotDot =
          result.length >= 2 &&
          lastSegmentLength === 2 &&
          result.charCodeAt(result.length - 1) === DOT &&
          result.charCodeAt(result.length - 2) === DOT;
        if (!endsWithDotDot) {
          if (result.length > 2) {
            const lastSlashIndex = result.lastIndexOf("/");
            if (lastSlashIndex === -1) {
              result = "";
              lastSegmentLength = 0;
            } else {
              result = result.slice(0, lastSlashIndex);
              lastSegmentLength = result.length - 1 - result.lastIndexOf("/");
            }
            lastSlash = index;
            dots = 0;
            continue;
          } else if (result.length !== 0) {
            result = "";
            lastSegmentLength = 0;
            lastSlash = index;
            dots = 0;
            continue;
          }
        }
        if (allowAboveRoot) {
          result += result.length > 0 ? "/.." : "..";
          lastSegmentLength = 2;
        }
      } else {
        const segment = path.slice(lastSlash + 1, index);
        result = result.length > 0 ? `${result}/${segment}` : segment;
        lastSegmentLength = index - lastSlash - 1;
      }
      lastSlash = index;
      dots = 0;
    } else if (code === DOT && dots !== -1) {
      dots += 1;
    } else {
      dots = -1;
    }
  }
  return result;
}

export function isAbsolute(path: string): boolean {
  return path.charCodeAt(0) === SLASH;
}

export function normalize(path: string): string {
  if (path.length === 0) return ".";
  const absolute = isAbsolute(path);
  const trailingSeparator = path.charCodeAt(path.length - 1) === SLASH;
  let normalized = normalizeString(path, !absolute);
  if (normalized.length === 0) {
    if (absolute) return "/";
    return trailingSeparator ? "./" : ".";
  }
  if (trailingSeparator) normalized += "/";
  return absolute ? `/${normalized}` : normalized;
}

export function resolve(...paths: string[]): string {
  let resolved = "";
  let resolvedAbsolute = false;
  for (let index = paths.length - 1; index >= -1 && !resolvedAbsolute; index -= 1) {
    const path = index >= 0 ? (paths[index] ?? "") : cwd();
    if (path.length === 0) continue;
    resolved = `${path}/${resolved}`;
    resolvedAbsolute = isAbsolute(path);
  }
  resolved = normalizeString(resolved, !resolvedAbsolute);
  if (resolvedAbsolute) return `/${resolved}`;
  return resolved.length > 0 ? resolved : ".";
}

export function join(...paths: string[]): string {
  const parts = paths.filter((path) => path.length > 0);
  return parts.length === 0 ? "." : normalize(parts.join("/"));
}

export function relative(from: string, to: string): string {
  if (from === to) return "";
  const fromPath = resolve(from);
  const toPath = resolve(to);
  if (fromPath === toPath) return "";
  const fromStart = 1;
  const fromEnd = fromPath.length;
  const fromLength = fromEnd - fromStart;
  const toStart = 1;
  const toLength = toPath.length - toStart;
  const length = Math.min(fromLength, toLength);
  let lastCommonSep = -1;
  let index = 0;
  for (; index < length; index += 1) {
    const fromCode = fromPath.charCodeAt(fromStart + index);
    if (fromCode !== toPath.charCodeAt(toStart + index)) break;
    if (fromCode === SLASH) lastCommonSep = index;
  }
  if (index === length) {
    if (toLength > length) {
      // from is a prefix of to: "/foo/bar" to "/foo/bar/baz", or from is the root.
      if (toPath.charCodeAt(toStart + index) === SLASH) return toPath.slice(toStart + index + 1);
      if (index === 0) return toPath.slice(toStart + index);
    } else if (fromLength > length) {
      // to is a prefix of from: "/foo/bar/baz" to "/foo/bar", or to is the root.
      if (fromPath.charCodeAt(fromStart + index) === SLASH) lastCommonSep = index;
      else if (index === 0) lastCommonSep = 0;
    }
  }
  let up = "";
  for (index = fromStart + lastCommonSep + 1; index <= fromEnd; index += 1) {
    if (index === fromEnd || fromPath.charCodeAt(index) === SLASH) up += up.length === 0 ? ".." : "/..";
  }
  return `${up}${toPath.slice(toStart + lastCommonSep)}`;
}

export function dirname(path: string): string {
  if (path.length === 0) return ".";
  const hasRoot = isAbsolute(path);
  let end = -1;
  let matchedSlash = true;
  for (let index = path.length - 1; index >= 1; index -= 1) {
    if (path.charCodeAt(index) === SLASH) {
      if (!matchedSlash) {
        end = index;
        break;
      }
    } else {
      matchedSlash = false;
    }
  }
  if (end === -1) return hasRoot ? "/" : ".";
  if (hasRoot && end === 1) return "//";
  return path.slice(0, end);
}

export function basename(path: string, suffix?: string): string {
  let start = 0;
  let end = -1;
  let matchedSlash = true;
  if (suffix !== undefined && suffix.length > 0 && suffix.length <= path.length) {
    if (suffix === path) return "";
    let suffixIndex = suffix.length - 1;
    let firstNonSlashEnd = -1;
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const code = path.charCodeAt(index);
      if (code === SLASH) {
        if (!matchedSlash) {
          start = index + 1;
          break;
        }
      } else {
        if (firstNonSlashEnd === -1) {
          matchedSlash = false;
          firstNonSlashEnd = index + 1;
        }
        if (suffixIndex >= 0) {
          if (code === suffix.charCodeAt(suffixIndex)) {
            suffixIndex -= 1;
            if (suffixIndex === -1) end = index;
          } else {
            suffixIndex = -1;
            end = firstNonSlashEnd;
          }
        }
      }
    }
    if (start === end) end = firstNonSlashEnd;
    else if (end === -1) end = path.length;
    return path.slice(start, end);
  }
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (path.charCodeAt(index) === SLASH) {
      if (!matchedSlash) {
        start = index + 1;
        break;
      }
    } else if (end === -1) {
      matchedSlash = false;
      end = index + 1;
    }
  }
  return end === -1 ? "" : path.slice(start, end);
}

export function extname(path: string): string {
  let startDot = -1;
  let startPart = 0;
  let end = -1;
  let matchedSlash = true;
  let preDotState = 0;
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const code = path.charCodeAt(index);
    if (code === SLASH) {
      if (!matchedSlash) {
        startPart = index + 1;
        break;
      }
      continue;
    }
    if (end === -1) {
      matchedSlash = false;
      end = index + 1;
    }
    if (code === DOT) {
      if (startDot === -1) startDot = index;
      else if (preDotState !== 1) preDotState = 1;
    } else if (startDot !== -1) {
      preDotState = -1;
    }
  }
  if (
    startDot === -1 ||
    end === -1 ||
    preDotState === 0 ||
    (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1)
  ) {
    return "";
  }
  return path.slice(startDot, end);
}

const path = { sep, delimiter, isAbsolute, normalize, resolve, join, relative, dirname, basename, extname };

export const posix = path;

export default { ...path, posix: path };
