// Builds the native renderer for this machine and puts it into its npm package, packages/tmdr-native/npm/<system>/.
// Publishes nothing. packages/tmdr-native/build/tmdr is left alone, because a preview may be running from it.
//
//   node scripts/pack-native.mjs          fills the package
//   node scripts/pack-native.mjs --pack   also writes its tarball to packages/tmdr-native/build/
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const native = path.join(root, "packages", "tmdr-native");
const target = path.join(native, "npm", `${process.platform}-${process.arch}`);
if (!fs.existsSync(path.join(target, "package.json"))) {
  throw new Error(`no native package for ${process.platform}-${process.arch} in ${path.dirname(target)}`);
}

const blood = path.join(os.homedir(), ".blood", "bin");
const env = { ...process.env, PATH: `${blood}:${process.env.PATH}`, BLOOD_TOOLCHAIN_AUTO: "1" };
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", env, ...options });

run(process.execPath, [path.join(root, "scripts", "build-native.mjs")]);
// Built next to its place and moved there: a preview that runs from the old file keeps it.
const built = path.join(target, "tmdr.new");
run("blood", ["build", "tmdr.main", "-o", built], { cwd: native });
fs.renameSync(built, path.join(target, "tmdr"));

fs.copyFileSync(path.join(root, "LICENSE"), path.join(target, "LICENSE"));
const toolchain = fs.realpathSync(path.join(blood, "..", "default"));
const notices = [
  fs.readFileSync(path.join(native, "gen", "THIRD-PARTY-NOTICES.md"), "utf8"),
  "## Blood\n",
  "The binary contains Blood's runtime and standard library.\n",
  ...["LICENSE", "THIRD-PARTY-NOTICES.md", "UNICODE-LICENSE.txt"].map(
    (file) => `\`\`\`\`text\n${fs.readFileSync(path.join(toolchain, file), "utf8").trim()}\n\`\`\`\`\n`,
  ),
];
fs.writeFileSync(path.join(target, "THIRD-PARTY-NOTICES.md"), notices.join("\n"));

if (process.argv.includes("--pack")) run("pnpm", ["pack", "--pack-destination", path.join(native, "build")], { cwd: target });
