import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import { checkLibraries, nativePackage } from "../../src/native-binary";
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
  assert.deepEqual(nativePackage({ platform: "linux", arch: "x64", release: "6.8.0-45-generic" }), {
    kind: "supported",
    name: "tmdr-native-linux-x64",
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
    const { name, os: [system], cpu: [arch] } = manifest(path.join(npm, target));
    assert.equal(name, `tmdr-native-${system}-${arch}`);
    assert.equal(target, `${system}-${arch}`);
    return name;
  });
  assert.deepEqual(Object.keys(manifest(root).optionalDependencies), names);
});

test("a binary whose libraries are missing says what to install", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-libraries-"));
  const script = (name: string, body: string) => {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path.join(dir, name);
  };
  try {
    checkLibraries(script("fine", "exit 0"));
    const linker = "tmdr: error while loading shared libraries: libWPEWebKit-2.0.so.1: cannot open shared object file";
    assert.throws(() => checkLibraries(script("missing", `echo "${linker}" >&2; exit 127`)), (error: Error) => {
      assert.match(error.message, /libWPEWebKit-2\.0\.so\.1: cannot open/);
      assert.match(error.message, /WPE WebKit 2\.54 or later/);
      return true;
    });
    assert.throws(() => checkLibraries(path.join(dir, "absent")), /ENOENT/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
