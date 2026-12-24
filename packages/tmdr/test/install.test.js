// Installs tmdr with the real npm and pnpm from a local registry, publishes a newer terminal-markdown-render
// the way a release does, and checks what each update path ends up running. tmdr releases together with
// terminal-markdown-render: tmdr X.Y.Z depends on terminal-markdown-render >=X.Y.Z, which these tests mirror.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { startRegistry } from "./support/registry.js";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const MANIFEST = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8"));
const SHIM = fs.readFileSync(path.join(PACKAGE_DIR, "bin", "tmdr.js"), "utf8");
const HAS_PNPM = spawnSync("pnpm", ["--version"], { stdio: "ignore", shell: process.platform === "win32" }).status === 0;
const SLOW = { timeout: 180_000, skip: process.platform === "win32" && "the sandbox uses POSIX paths" };

const cleanup = [];
after(() => {
  for (const step of cleanup) step();
});

async function setup() {
  const registry = await startRegistry();
  // The real path: under a symlinked temp folder (macOS /var) npx records broken paths and reinstalls every run,
  // which would hide its real caching.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-install-")));
  cleanup.push(() => registry.close(), () => fs.rmSync(root, { recursive: true, force: true }));
  // Empty npm configs, so the user's own (registry, allow-scripts, auth) stays out. npm refuses one file for both.
  const userrc = path.join(root, "user.npmrc");
  const globalrc = path.join(root, "global.npmrc");
  fs.writeFileSync(userrc, "");
  fs.writeFileSync(globalrc, "");
  const env = {
    ...process.env,
    npm_config_registry: registry.url,
    npm_config_userconfig: userrc,
    npm_config_globalconfig: globalrc,
    npm_config_cache: path.join(root, "cache"),
    npm_config_prefix: path.join(root, "prefix"),
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_yes: "true",
    PNPM_HOME: path.join(root, "pnpm"),
    PATH: [path.join(root, "prefix", "bin"), path.join(root, "pnpm", "bin"), process.env.PATH].join(path.delimiter),
  };
  // pnpm 11 does not read npm_config_registry from the environment.
  const pnpmFlags = ["--registry", registry.url, "--store-dir", path.join(root, "store"), "--config.minimum-release-age=0"];

  // Runs a command asynchronously: the registry answers from this process, so a synchronous spawn would hang.
  const sh = (command, args) =>
    new Promise((resolve) => {
      const child = spawn(command, args, { cwd: root, env });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => resolve({ code, out: out.trim() }));
    });

  const releaseMain = (version) =>
    registry.publish(
      { name: "terminal-markdown-render", version, bin: { "terminal-markdown-render": "cli.js", tmdr: "cli.js" } },
      { "cli.js": `#!/usr/bin/env node\nconsole.log("terminal-markdown-render ${version} " + JSON.stringify(process.argv.slice(2)));\n` },
    );
  // Both packages, as the fixed changesets group releases them.
  const release = (version) => {
    releaseMain(version);
    registry.publish(
      { ...MANIFEST, version, scripts: undefined, dependencies: { "terminal-markdown-render": `>=${version}` } },
      { "bin/tmdr.js": SHIM },
    );
  };

  return {
    registry,
    release,
    releaseMain,
    npm: (...args) => sh("npm", args),
    npx: (...args) => sh("npx", args),
    pnpm: (...args) => sh("pnpm", [...args, ...pnpmFlags]),
    // What a command on PATH runs, by the version line the fake terminal-markdown-render prints.
    runs: async (bin, ...args) => (await sh(path.join(root, ...bin.split("/")), args)).out,
  };
}

test("npm: a global install runs the newest terminal-markdown-render under both command names", SLOW, async () => {
  const s = await setup();
  s.release("1.0.0");
  s.registry.publish(
    { name: "terminal-markdown-render", version: "1.1.0", bin: { tmdr: "cli.js" } },
    { "cli.js": `#!/usr/bin/env node\nconsole.log("terminal-markdown-render 1.1.0 " + JSON.stringify(process.argv.slice(2)));\n` },
  );
  const install = await s.npm("i", "-g", "tmdr");
  assert.equal(install.code, 0, install.out);
  assert.equal(await s.runs("prefix/bin/tmdr", "README.md", "--split", "right"), 'terminal-markdown-render 1.1.0 ["README.md","--split","right"]');
  assert.match(await s.runs("prefix/bin/terminal-markdown-render"), /^terminal-markdown-render 1\.1\.0 /);
});

test("npm: installing tmdr again moves to a newer terminal-markdown-render", SLOW, async () => {
  const s = await setup();
  s.release("1.0.0");
  await s.npm("i", "-g", "tmdr");
  assert.match(await s.runs("prefix/bin/tmdr"), /^terminal-markdown-render 1\.0\.0 /);
  s.release("1.1.0");
  const again = await s.npm("i", "-g", "tmdr");
  assert.equal(again.code, 0, again.out);
  assert.match(await s.runs("prefix/bin/tmdr"), /^terminal-markdown-render 1\.1\.0 /);
});

test("npm: npm update -g moves to a newer terminal-markdown-render", SLOW, async () => {
  const s = await setup();
  s.release("1.0.0");
  await s.npm("i", "-g", "tmdr");
  s.release("1.1.0");
  const update = await s.npm("update", "-g");
  assert.equal(update.code, 0, update.out);
  assert.match(await s.runs("prefix/bin/tmdr"), /^terminal-markdown-render 1\.1\.0 /);
});

test("npx: npx tmdr moves to a newer terminal-markdown-render once tmdr releases with it", SLOW, async () => {
  const s = await setup();
  s.release("1.0.0");
  assert.match((await s.npx("tmdr", "a.md")).out, /terminal-markdown-render 1\.0\.0 \["a\.md"\]$/);
  s.release("1.1.0");
  assert.match((await s.npx("tmdr", "a.md")).out, /terminal-markdown-render 1\.1\.0 \["a\.md"\]$/);
});

// Why tmdr releases with every terminal-markdown-render release (the fixed group in .changeset/config.json):
// npx reuses its cached install until tmdr itself has a new version. If npm changes that, this test says so.
test("npx: without a tmdr release, npx tmdr keeps its cached terminal-markdown-render", SLOW, async () => {
  const s = await setup();
  s.release("1.0.0");
  assert.match((await s.npx("tmdr")).out, /terminal-markdown-render 1\.0\.0 /);
  s.releaseMain("1.1.0");
  assert.match((await s.npx("tmdr")).out, /terminal-markdown-render 1\.0\.0 /);
});

test("pnpm: pnpm update -g moves to a newer terminal-markdown-render", { ...SLOW, skip: SLOW.skip || (!HAS_PNPM && "pnpm is not installed") }, async () => {
  const s = await setup();
  s.release("1.0.0");
  const install = await s.pnpm("add", "-g", "tmdr");
  assert.equal(install.code, 0, install.out);
  assert.match(await s.runs("pnpm/bin/tmdr"), /^terminal-markdown-render 1\.0\.0 /);
  s.release("1.1.0");
  const update = await s.pnpm("update", "-g");
  assert.equal(update.code, 0, update.out);
  assert.match(await s.runs("pnpm/bin/tmdr"), /^terminal-markdown-render 1\.1\.0 /);
});

// The README tells npm users to install one of the two packages. This keeps that advice true.
test("npm: refuses a global tmdr next to a global terminal-markdown-render, as the README says", SLOW, async () => {
  const s = await setup();
  s.release("1.0.0");
  assert.equal((await s.npm("i", "-g", "terminal-markdown-render")).code, 0);
  const second = await s.npm("i", "-g", "tmdr");
  assert.notEqual(second.code, 0);
  assert.match(second.out, /EEXIST/);
  // npx still works next to it: it links no commands.
  assert.match((await s.npx("tmdr")).out, /terminal-markdown-render 1\.0\.0 /);
});
