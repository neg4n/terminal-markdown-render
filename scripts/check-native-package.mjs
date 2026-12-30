// The prepack script of every package in packages/tmdr-native/npm: refuses to pack one without its binary, which Git
// does not have. Runs in the package's folder, on any system.
import fs from "node:fs";

const { name, os, cpu } = JSON.parse(fs.readFileSync("package.json", "utf8"));
const ARM64_MACHO = "cffaedfe0c000001";
const magic = { "darwin-arm64": ARM64_MACHO }[`${os}-${cpu}`];
if (!magic) throw new Error(`${name}: check-native-package.mjs does not know what a ${os}-${cpu} binary starts with`);

for (const file of ["tmdr", "LICENSE", "THIRD-PARTY-NOTICES.md", "COPYRIGHT-library.html"]) {
  if (!fs.existsSync(file)) throw new Error(`${name}: no ${file}. Run node scripts/pack-native.mjs on ${os}-${cpu} first.`);
}
const start = fs.readFileSync("tmdr").subarray(0, magic.length / 2).toString("hex");
if (start !== magic) throw new Error(`${name}: tmdr is not a ${os}-${cpu} binary (it starts with ${start})`);
// Artifacts of GitHub Actions lose the mode.
fs.chmodSync("tmdr", 0o755);
