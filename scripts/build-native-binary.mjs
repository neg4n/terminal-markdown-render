// Compiles the native renderer for this machine and puts the binary at the path given. The files it embeds come from
// scripts/build-native.mjs, which has to run first.
//
//   node scripts/build-native-binary.mjs packages/tmdr-native/build/tmdr
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const native = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "packages", "tmdr-native");
if (!process.argv[2]) throw new Error("usage: node scripts/build-native-binary.mjs <path of the binary>");
const to = path.resolve(process.argv[2]);

// The oldest macOS it runs on. Without it the shims are compiled for the SDK's version.
const env = { MACOSX_DEPLOYMENT_TARGET: "15.0", ...process.env };
execFileSync("cargo", ["build", "--release", "--locked", "-p", "tmdr"], { cwd: native, env, stdio: "inherit" });
const metadata = execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps", "--locked"], { cwd: native, encoding: "utf8" });

// Copied next to its place and moved there: a preview that runs from the old file keeps it.
fs.mkdirSync(path.dirname(to), { recursive: true });
fs.copyFileSync(path.join(JSON.parse(metadata).target_directory, "release", "tmdr"), `${to}.new`);
fs.renameSync(`${to}.new`, to);
