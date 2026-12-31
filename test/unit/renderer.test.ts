import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import { installedBinary, startProblem } from "../../src/native-binary";
import { chooseRenderer, pickHere, pickRenderer } from "../../src/renderer";
import type { Host } from "../../src/renderer";

const choose = (args: string[], env: NodeJS.ProcessEnv = {}) => chooseRenderer(args, env);

test("without a wish the command line stays as it was", () => {
  const args = ["a.md", "--split", "right", "--size=0.4", "--unknown", "-x"];
  assert.deepEqual(choose(args), { kind: "auto", args });
  assert.deepEqual(choose(args, { TMDR_RENDERER: "" }), { kind: "auto", args });
});

test("--renderer picks the renderer and is taken off the command line, wherever it stands", () => {
  const native = { kind: "native", args: ["a.md", "--split", "right"] };
  assert.deepEqual(choose(["--renderer", "native", "a.md", "--split", "right"]), native);
  assert.deepEqual(choose(["a.md", "--renderer=native", "--split", "right"]), native);
  assert.deepEqual(choose(["a.md", "--split", "right", "--renderer", "native"]), native);
});

test("TMDR_RENDERER picks the renderer, and --renderer overrides it", () => {
  const env = { TMDR_RENDERER: "native" };
  assert.deepEqual(choose(["a.md"], env), { kind: "native", args: ["a.md"] });
  assert.deepEqual(choose(["a.md", "--renderer", "pixel"], env), { kind: "pixel", args: ["a.md"] });
});

test("the last --renderer wins, and none is left behind", () => {
  assert.deepEqual(choose(["--renderer=pixel", "a.md", "--renderer", "native"]), { kind: "native", args: ["a.md"] });
});

test("after --, --renderer is a file name", () => {
  const args = ["--", "--renderer", "native"];
  assert.deepEqual(choose(args), { kind: "auto", args });
});

test("an unknown renderer is refused, naming where it came from", () => {
  const refused = (reason: string) => ({ kind: "invalid", args: ["a.md"], reason });
  assert.deepEqual(choose(["--renderer", "webgl", "a.md"]), refused("invalid --renderer webgl (pixel, native)"));
  assert.deepEqual(choose(["a.md", "--renderer"]), refused("invalid --renderer (pixel, native)"));
  assert.deepEqual(choose(["a.md"], { TMDR_RENDERER: "webgl" }), refused("invalid TMDR_RENDERER webgl (pixel, native)"));
});

const MAC: Host = {
  platform: "darwin",
  arch: "arm64",
  release: "24.0.0",
  installedBinary: (name) => `/packages/${name}/tmdr`,
  startProblem: () => null,
  pixelProblem: () => null,
};
const LINUX: Host = { ...MAC, platform: "linux", arch: "x64", release: "6.8.0-45-generic" };
const never = () => assert.fail("asked for what does not matter");

test("native draws wherever it can, without being asked", () => {
  const mac = { kind: "native", binary: "/packages/tmdr-native-darwin-arm64/tmdr" };
  const linux = { kind: "native", binary: "/packages/tmdr-native-linux-x64/tmdr" };
  for (const asked of ["auto", "native"] as const) {
    assert.deepEqual(pickRenderer(asked, { ...MAC, startProblem: never, pixelProblem: never }), mac);
    assert.deepEqual(pickRenderer(asked, { ...LINUX, pixelProblem: never }), linux);
  }
});

const WITHOUT_NATIVE: Record<string, { host: Host; says: RegExp }> = {
  "macOS 14": { host: { ...MAC, release: "23.6.0", installedBinary: never }, says: /macOS 15 or later/ },
  "an Intel Mac": { host: { ...MAC, arch: "x64", installedBinary: never }, says: /Apple silicon/ },
  "arm64 Linux": { host: { ...LINUX, arch: "arm64", installedBinary: never }, says: /x64 Linux/ },
  "WSL1": { host: { ...LINUX, release: "4.4.0-19041-Microsoft", installedBinary: never }, says: /kernel 5/ },
  "Windows": { host: { ...LINUX, platform: "win32", release: "10.0.26100", installedBinary: never }, says: /x64 Linux/ },
  "musl, where no package is installed": {
    host: { ...LINUX, installedBinary: () => null, startProblem: never },
    says: /tmdr-native-linux-x64 is missing[^]*Alpine/,
  },
  "a Linux that cannot start it": { host: { ...LINUX, startProblem: () => "no WebKit" }, says: /^no WebKit\n/ },
};

for (const [name, { host, says }] of Object.entries(WITHOUT_NATIVE)) {
  test(`${name}: pixel draws, and a native that was asked for says why it cannot`, () => {
    assert.deepEqual(pickRenderer("auto", host), { kind: "pixel" });
    const refused = pickRenderer("native", { ...host, pixelProblem: never });
    assert.equal(refused.kind, "none");
    assert.match(refused.kind === "none" ? refused.reason : "", says);
  });
}

test("pixel that was asked for draws without a look at native", () => {
  assert.deepEqual(pickRenderer("pixel", { ...LINUX, installedBinary: never, startProblem: never }), { kind: "pixel" });
});

test("an unknown renderer is not replaced by one that works", () => {
  const reason = "invalid TMDR_RENDERER gtk (pixel, native)";
  assert.deepEqual(pickHere(choose([], { TMDR_RENDERER: "gtk" })), { kind: "none", reason });
});

test("where neither can draw, the reason is pixel's", () => {
  const host: Host = { ...LINUX, platform: "win32", pixelProblem: () => "not yet" };
  for (const asked of ["auto", "pixel"] as const) {
    assert.deepEqual(pickRenderer(asked, host), { kind: "none", reason: "not yet" });
  }
});

test("the main package installs a native package for every one in the workspace", () => {
  const root = path.join(__dirname, "..", "..");
  const npm = path.join(root, "packages", "tmdr-native", "npm");
  const manifest = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const names = fs.readdirSync(npm).map((target) => {
    const { name, os: [system], cpu: [arch] } = manifest(path.join(npm, target));
    assert.equal(name, `tmdr-native-${system}-${arch}`);
    assert.equal(target, `${system}-${arch}`);
    return name;
  });
  assert.deepEqual(Object.keys(manifest(root).optionalDependencies), names);
});

test("a binary that cannot draw says what is missing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-libraries-"));
  const script = (name: string, body: string) => {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path.join(dir, name);
  };
  try {
    assert.equal(startProblem(script("fine", '[ "$*" = --can-draw ]')), null);
    const linker = "tmdr: error while loading shared libraries: libWPEWebKit-2.0.so.1: cannot open shared object file";
    const missing = startProblem(script("missing", `echo "${linker}" >&2; exit 127`)) ?? "";
    assert.match(missing, /libWPEWebKit-2\.0\.so\.1: cannot open/);
    assert.match(missing, /WPE WebKit 2\.54 or later/);
    const own = script("own", 'echo "terminal-markdown-render: no sandbox." >&2; echo "Install bubblewrap." >&2; exit 1');
    assert.equal(startProblem(own), "no sandbox.\nInstall bubblewrap.");
    assert.match(startProblem(script("killed", "kill -9 $$")) ?? "", /it ended with SIGKILL/);
    assert.match(startProblem(path.join(dir, "absent")) ?? "", /ENOENT/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("a native package counts as installed only with a binary that can run", () => {
  assert.equal(installedBinary("tmdr-native-no-such-system"), null);
  const name = "tmdr-native-test";
  const directory = path.join(__dirname, "..", "..", "node_modules", name);
  fs.mkdirSync(directory);
  try {
    fs.writeFileSync(path.join(directory, "package.json"), "{}");
    assert.equal(installedBinary(name), null);
    const binary = path.join(directory, "tmdr");
    fs.writeFileSync(binary, "", { mode: 0o755 });
    assert.equal(installedBinary(name), binary);
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test("both renderers print the same usage", () => {
  const root = path.join(__dirname, "..", "..");
  const usage = (file: string, literal: RegExp) => literal.exec(fs.readFileSync(path.join(root, file), "utf8"))?.[1];
  const node = usage("src/usage.ts", /const USAGE = `([^`]+)`/);
  assert.ok(node);
  assert.equal(usage("packages/tmdr-native/crates/tmdr-core/src/cli.rs", /const USAGE: &str = "([^"]+)"/), node);
});
