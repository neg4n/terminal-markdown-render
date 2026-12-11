// Copies Mermaid's browser bundle and its licence texts into dist/vendor/mermaid,
// so the published package does not depend on the mermaid package.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(root, "node_modules", "mermaid");
const target = path.join(root, "dist", "vendor", "mermaid");
const files = ["dist/mermaid.min.js", "LICENSE", "THIRD_PARTY_NOTICES"];

const missing = files.filter((file) => !fs.existsSync(path.join(source, file)));
if (missing.length > 0) {
  console.error(`vendor-mermaid: missing ${missing.map((file) => path.join(source, file)).join(", ")}. Run pnpm install.`);
  process.exit(1);
}

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
for (const file of files) fs.copyFileSync(path.join(source, file), path.join(target, path.basename(file)));
