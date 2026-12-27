// Builds the native renderer and packs it as the npm package terminal-markdown-render installs on Apple silicon Macs.
// Writes the package to packages/tmdr-native/build/npm/ and its tarball next to it. Publishes nothing. packages/tmdr-native/build/tmdr is left
// alone, because a preview may be running from it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const native = path.join(root, "packages", "tmdr-native");
const out = path.join(native, "build", "npm");

if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("the native renderer builds only on an Apple silicon Mac");

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
run(process.execPath, [path.join(root, "scripts", "build-native.mjs")]);
const binary = path.join(out, "tmdr");
run("blood", ["build", "tmdr.main", "-o", binary], {
  cwd: native,
  env: { ...process.env, PATH: `${path.join(os.homedir(), ".blood", "bin")}:${process.env.PATH}`, BLOOD_TOOLCHAIN_AUTO: "1" },
});
for (const file of ["package.json", "README.md"]) fs.copyFileSync(path.join(native, "npm", file), path.join(out, file));
fs.copyFileSync(path.join(root, "LICENSE"), path.join(out, "LICENSE"));
run("npm", ["pack", "--pack-destination", path.join(native, "build")], { cwd: out });
