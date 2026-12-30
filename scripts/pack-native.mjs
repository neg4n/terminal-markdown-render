// Builds the native renderer for this machine and puts it into its npm package, packages/tmdr-native/npm/<system>/.
// Publishes nothing. packages/tmdr-native/build/tmdr is left alone, because a preview may be running from it.
//
//   node scripts/pack-native.mjs          fills the package
//   node scripts/pack-native.mjs --pack   also writes its tarball to packages/tmdr-native/build/
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const native = path.join(root, "packages", "tmdr-native");
const target = path.join(native, "npm", `${process.platform}-${process.arch}`);
if (!fs.existsSync(path.join(target, "package.json"))) {
  throw new Error(`no native package for ${process.platform}-${process.arch} in ${path.dirname(target)}`);
}

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });
const read = (command, args) => execFileSync(command, args, { cwd: native, encoding: "utf8" });

run(process.execPath, [path.join(root, "scripts", "build-native.mjs")]);
run(process.execPath, [path.join(root, "scripts", "build-native-binary.mjs"), path.join(target, "tmdr")]);

fs.copyFileSync(path.join(root, "LICENSE"), path.join(target, "LICENSE"));
let crates;
try {
  crates = read("cargo-about", ["generate", "--locked", "--fail", "about.hbs"]);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  throw new Error("cargo-about is not installed. It lists the licences of the Rust crates: cargo install --locked cargo-about");
}
// The standard library's notices are a page of their own that comes with the toolchain.
const LIBRARY = "COPYRIGHT-library.html";
fs.copyFileSync(path.join(read("rustc", ["--print", "sysroot"]).trim(), "share", "doc", "rust", LIBRARY), path.join(target, LIBRARY));
const notices = [
  fs.readFileSync(path.join(native, "gen", "THIRD-PARTY-NOTICES.md"), "utf8").trimEnd(),
  crates.trim(),
  `## The Rust standard library\n\nThe binary contains parts of it. ${LIBRARY} has its notices.`,
];
fs.writeFileSync(path.join(target, "THIRD-PARTY-NOTICES.md"), `${notices.join("\n\n")}\n`);

if (process.argv.includes("--pack")) run("pnpm", ["pack", "--pack-destination", path.join(native, "build")], { cwd: target });
