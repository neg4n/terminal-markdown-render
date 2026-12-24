// Runs the shim against a fake terminal-markdown-render in a temporary node_modules, laid out the ways npm and
// pnpm install it: next to tmdr (hoisted), or inside tmdr's own node_modules (global installs).

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const SHIM = fileURLToPath(new URL("../bin/tmdr.js", import.meta.url));
const roots = [];

after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

// The fake command prints its arguments as JSON, then exits with the code in FAKE_EXIT,
// or kills itself with the signal in FAKE_SIGNAL, or waits up to 5 s for SIGTERM when FAKE_WAIT is set.
const FAKE = `#!/usr/bin/env node
process.stdout.write(JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.env.FAKE_SIGNAL) process.kill(process.pid, process.env.FAKE_SIGNAL);
else if (process.env.FAKE_WAIT) {
  process.on("SIGTERM", () => { process.stdout.write("got SIGTERM\\n"); process.exit(7); });
  setTimeout(() => process.exit(99), 5000);
} else process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;

function install({
  layout = "hoisted",
  bin = { "terminal-markdown-render": "dist/cli.js", tmdr: "dist/cli.js" },
  entry = "dist/cli.js",
  content = FAKE,
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-test-"));
  roots.push(root);
  const shimDir = path.join(root, "node_modules", "tmdr");
  fs.mkdirSync(path.join(shimDir, "bin"), { recursive: true });
  fs.copyFileSync(SHIM, path.join(shimDir, "bin", "tmdr.js"));
  fs.writeFileSync(path.join(shimDir, "package.json"), JSON.stringify({ name: "tmdr", type: "module" }));
  const base = layout === "nested" ? path.join(shimDir, "node_modules") : path.join(root, "node_modules");
  const target = path.join(base, "terminal-markdown-render");
  fs.mkdirSync(path.join(target, path.dirname(entry)), { recursive: true });
  fs.writeFileSync(path.join(target, "package.json"), JSON.stringify({ name: "terminal-markdown-render", version: "9.9.9", bin }));
  fs.writeFileSync(path.join(target, entry), content, { mode: 0o755 });
  return path.join(shimDir, "bin", "tmdr.js");
}

function run(shim, args = [], env = {}) {
  return spawnSync(process.execPath, [shim, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
}

test("passes every argument through unchanged", () => {
  const result = run(install(), ["README.md", "--split", "right", "with space", ""]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["README.md", "--split", "right", "with space", ""]);
});

test("exits with the command's exit code", () => {
  assert.equal(run(install(), [], { FAKE_EXIT: "3" }).status, 3);
});

test("finds the package inside its own node_modules, as a global install puts it", () => {
  const result = run(install({ layout: "nested" }), ["a.md"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["a.md"]);
});

test("follows the bin field when the entry file moves", () => {
  const result = run(install({ bin: { "terminal-markdown-render": "lib/main.mjs" }, entry: "lib/main.mjs" }), ["x"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["x"]);
});

test("accepts a bin field that is a single path", () => {
  const result = run(install({ bin: "cli.js", entry: "cli.js" }), ["y"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["y"]);
});

test("exits by the same signal as the command", () => {
  const result = run(install(), [], { FAKE_SIGNAL: "SIGTERM" });
  assert.equal(result.signal, "SIGTERM");
});

test("runs a JavaScript entry with the Node options from its shebang line", () => {
  const content = `#!/usr/bin/env -S node --no-warnings --max-old-space-size=100\nconsole.log(JSON.stringify(process.execArgv));\n`;
  const result = run(install({ content }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["--no-warnings", "--max-old-space-size=100"]);
});

test("runs an entry that is not JavaScript as an executable", { skip: process.platform === "win32" }, () => {
  const result = run(install({ bin: { "terminal-markdown-render": "bin/run" }, entry: "bin/run", content: "#!/bin/sh\necho \"sh $*\"\n" }), ["a", "b"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "sh a b");
});

test("passes SIGTERM on to the command and waits for it", async () => {
  const child = spawn(process.execPath, [install()], { env: { ...process.env, FAKE_WAIT: "1" } });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    if (output.includes("[]")) child.kill("SIGTERM");
  });
  const code = await new Promise((resolve) => child.on("exit", (exitCode) => resolve(exitCode)));
  assert.match(output, /got SIGTERM/);
  assert.equal(code, 7);
});

test("says how to fix a missing terminal-markdown-render", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-test-"));
  roots.push(root);
  const shim = path.join(root, "tmdr.js");
  fs.copyFileSync(SHIM, shim);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  const result = run(shim);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /terminal-markdown-render is not installed next to tmdr/);
});
