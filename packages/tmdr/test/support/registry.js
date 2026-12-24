// A local npm registry for install tests: it serves packages from memory, so a test can publish a new version of
// terminal-markdown-render, move a dist-tag, and watch what a real npm or pnpm does with it. No network.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export async function startRegistry() {
  const packages = new Map(); // name -> { versions: Map<version, { manifest, tarball }>, tags: {} }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-registry-"));

  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    const entry = packages.get(parts[0]);
    if (entry && parts.length === 1) {
      const versions = Object.fromEntries([...entry.versions].map(([version, { manifest, tarball }]) => [
        version,
        {
          ...manifest,
          _id: `${manifest.name}@${version}`,
          dist: {
            tarball: `${base}/${manifest.name}/-/${manifest.name}-${version}.tgz`,
            shasum: crypto.createHash("sha1").update(tarball).digest("hex"),
            integrity: `sha512-${crypto.createHash("sha512").update(tarball).digest("base64")}`,
          },
        },
      ]));
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" });
      response.end(JSON.stringify({ name: parts[0], "dist-tags": entry.tags, versions }));
      return;
    }
    const match = entry && parts[1] === "-" && parts[2]?.match(/-(\d+\.\d+\.\d+[^/]*)\.tgz$/);
    const version = match && entry.versions.get(match[1]);
    if (version) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(version.tarball);
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end("{}");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    url: `${base}/`,

    // Publishes a package from a map of file paths to contents, and points `latest` at it unless told otherwise.
    publish(manifest, files, { tag = "latest" } = {}) {
      const root = fs.mkdtempSync(path.join(work, "pack-"));
      const dir = path.join(root, "package");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest, null, 2));
      for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), content, { mode: 0o755 });
      }
      const tarball = execFileSync("tar", ["-czf", "-", "-C", root, "package"]);
      const entry = packages.get(manifest.name) ?? { versions: new Map(), tags: {} };
      entry.versions.set(manifest.version, { manifest, tarball });
      if (tag) entry.tags[tag] = manifest.version;
      packages.set(manifest.name, entry);
    },

    // Points a dist-tag at a version that was published before.
    tag(name, version, tag = "latest") {
      packages.get(name).tags[tag] = version;
    },

    close() {
      server.close();
      fs.rmSync(work, { recursive: true, force: true });
    },
  };
}
