// node scripts/dump-html-node.mjs <file>
// Prints the HTML tmdr --dump-html <file> prints, made in Node: the same dumpHtml (src/engine/dump.ts) the engine runs,
// over Node's own fs and path instead of the engine's modules. The two outputs must be equal byte for byte.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const file = process.argv[2];
if (!file) {
  console.error("usage: node scripts/dump-html-node.mjs <file>");
  process.exit(2);
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cache = path.join(root, "node_modules", ".cache", "tmdr-native");
const bundled = path.join(cache, "dump.cjs");
fs.mkdirSync(cache, { recursive: true });
await build({
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  packages: "external",
  entryPoints: [path.join(root, "src", "engine", "dump.ts")],
  outfile: bundled,
  logLevel: "warning",
});

const { dumpHtml } = createRequire(import.meta.url)(bundled);
const dumped = await dumpHtml(path.resolve(file));
process.stdout.write(dumped.html);
process.exitCode = dumped.kind === "page" ? 0 : 1;
