// The prepack script of every package in packages/tmdr-native/npm: refuses to pack one without its binary, which Git
// does not have. Runs in the package's folder, on any system.
import fs from "node:fs";

const { name, os, cpu } = JSON.parse(fs.readFileSync("package.json", "utf8"));
// What a binary has at which byte, in hex. An ELF file names its processor at byte 18.
const marks = {
  "darwin-arm64": { 0: "cffaedfe0c000001" },
  "linux-x64": { 0: "7f454c4602", 18: "3e00" },
}[`${os}-${cpu}`];
if (!marks) throw new Error(`${name}: check-native-package.mjs does not know what a ${os}-${cpu} binary starts with`);

for (const file of ["tmdr", "LICENSE", "THIRD-PARTY-NOTICES.md", "COPYRIGHT-library.html"]) {
  if (!fs.existsSync(file)) throw new Error(`${name}: no ${file}. Run node scripts/pack-native.mjs on ${os}-${cpu} first.`);
}
const binary = fs.readFileSync("tmdr");
for (const [at, expected] of Object.entries(marks)) {
  const found = binary.subarray(Number(at), Number(at) + expected.length / 2).toString("hex");
  if (found !== expected) throw new Error(`${name}: tmdr is not a ${os}-${cpu} binary (byte ${at} starts ${found})`);
}
// Artifacts of GitHub Actions lose the mode.
fs.chmodSync("tmdr", 0o755);
