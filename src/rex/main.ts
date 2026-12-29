import net from "node:net";
import path from "node:path";

import { log } from "./log";
import { servePlugin } from "./plugin";
import { removeStaleDirectories, startPixelPreview } from "./preview-process";

// The program that Rex runs as the plugin tmdr: terminal-markdown-render --rex. Rex writes to fd 3 and reads fd 4.

if (process.env.REX_PLUGIN_PIPES !== "3,4") {
  log("only Rex runs this, for its preview block. https://github.com/neg4n/terminal-markdown-render#rex says how to add it.");
  process.exit(1);
}
// Not for the previews.
delete process.env.REX_PLUGIN_PIPES;

const { version }: { version: string } = require(path.join(__dirname, "..", "..", "package.json"));

removeStaleDirectories();
servePlugin({
  input: new net.Socket({ fd: 3, readable: true, writable: false }),
  output: new net.Socket({ fd: 4, readable: false, writable: true }),
  start: startPixelPreview,
  version,
  log,
  exit: (code) => process.exit(code),
});
