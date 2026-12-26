// node:url in the engine bundle: Node's POSIX pathToFileURL and fileURLToPath.
import { resolve } from "./node-path";

import { NativeError } from "./native";

// What Node (24) encodes before it sets the URL's pathname: % first, so nothing is encoded twice; the characters the
// setter would drop or read as a separator; ? and #, which the setter encodes too; and the characters RFC 1738 calls
// unsafe that the setter leaves alone.
const PATH_CHARS: readonly (readonly [RegExp, string])[] = [
  [/%/g, "%25"],
  [/\\/g, "%5C"],
  [/\n/g, "%0A"],
  [/\r/g, "%0D"],
  [/\t/g, "%09"],
  [/\?/g, "%3F"],
  [/#/g, "%23"],
  [/\[/g, "%5B"],
  [/\]/g, "%5D"],
  [/\|/g, "%7C"],
  [/~/g, "%7E"],
];

export function pathToFileURL(path: string): URL {
  let resolved = resolve(path);
  // resolve drops a trailing slash; the URL keeps it.
  if (path.endsWith("/") && !resolved.endsWith("/")) resolved += "/";
  for (const [char, encoded] of PATH_CHARS) resolved = resolved.replace(char, encoded);
  // The pathname setter, not the parser: the parser would strip a leading or trailing space.
  const url = new URL("file:///");
  url.pathname = resolved;
  return url;
}

export function fileURLToPath(url: string | URL): string {
  const parsed = typeof url === "string" ? new URL(url) : url;
  if (parsed.protocol !== "file:") throw new NativeError("ERR_INVALID_URL_SCHEME: The URL must be of scheme file");
  if (parsed.hostname !== "") throw new NativeError("ERR_INVALID_FILE_URL_HOST: File URL host must be empty");
  if (/%2f/i.test(parsed.pathname)) {
    throw new NativeError("ERR_INVALID_FILE_URL_PATH: File URL path must not include encoded / characters");
  }
  return decodeURIComponent(parsed.pathname);
}

export default { pathToFileURL, fileURLToPath };
