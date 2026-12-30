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
const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: "15.0" };
const args = ["build", "--release", "--locked", "-p", "tmdr", "--message-format=json-render-diagnostics"];
const messages = execFileSync("cargo", args, { cwd: native, env, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
// cargo says where the binary is: its place depends on the user's configuration.
const built = messages
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .find((message) => message.reason === "compiler-artifact" && message.executable && message.target.name === "tmdr");
if (!built) throw new Error("cargo built no tmdr binary");

// Copied next to its place and moved there: a preview that runs from the old file keeps it.
fs.mkdirSync(path.dirname(to), { recursive: true });
fs.copyFileSync(built.executable, `${to}.new`);
fs.renameSync(`${to}.new`, to);
