import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "vitest";

import { nativePackage } from "../../src/native-binary";
import { chooseRenderer } from "../../src/renderer";

const choose = (args: string[], env: NodeJS.ProcessEnv = {}) => chooseRenderer(args, env);

test("pixel draws, with the command line as it was, unless something asks for another renderer", () => {
  const args = ["a.md", "--split", "right", "--size=0.4", "--unknown", "-x"];
  assert.deepEqual(choose(args), { kind: "pixel", args });
  assert.deepEqual(choose(args, { TMDR_RENDERER: "" }), { kind: "pixel", args });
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
  assert.deepEqual(choose(args), { kind: "pixel", args });
});

test("an unknown renderer is refused, naming where it came from", () => {
  const refused = (reason: string) => ({ kind: "invalid", reason });
  assert.deepEqual(choose(["--renderer", "webgl", "a.md"]), refused("invalid --renderer webgl (pixel, native)"));
  assert.deepEqual(choose(["a.md", "--renderer"]), refused("invalid --renderer (pixel, native)"));
  assert.deepEqual(choose(["a.md"], { TMDR_RENDERER: "webgl" }), refused("invalid TMDR_RENDERER webgl (pixel, native)"));
});

test("each system it is built for has a package, and the others are told what it needs", () => {
  assert.deepEqual(nativePackage({ platform: "darwin", arch: "arm64", release: "24.0.0" }), {
    kind: "supported",
    name: "tmdr-native-darwin-arm64",
  });
  for (const host of [
    { platform: "darwin", arch: "arm64", release: "23.6.0" },
    { platform: "darwin", arch: "x64", release: "24.0.0" },
    { platform: "linux", arch: "arm64", release: "6.8.0" },
  ] as const) {
    assert.equal(nativePackage(host).kind, "unsupported", `${host.platform} ${host.arch} ${host.release}`);
  }
});

test("the main package installs a native package for every one in the workspace", () => {
  const root = path.join(__dirname, "..", "..");
  const npm = path.join(root, "packages", "tmdr-native", "npm");
  const manifest = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const names = fs.readdirSync(npm).map((target) => {
    const { name, os, cpu } = manifest(path.join(npm, target));
    assert.equal(name, `tmdr-native-${os}-${cpu}`);
    assert.equal(target, `${os}-${cpu}`);
    return name;
  });
  assert.deepEqual(Object.keys(manifest(root).optionalDependencies), names);
});
