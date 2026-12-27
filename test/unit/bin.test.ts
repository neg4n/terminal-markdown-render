import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "vitest";

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));

test("a global install adds the long command and tmdr, and both run the launcher", () => {
  assert.deepEqual(manifest.bin, { "terminal-markdown-render": "dist/bin.js", tmdr: "dist/bin.js" });
});
