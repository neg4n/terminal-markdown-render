import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, expect, it } from "vitest";

import { decodePath, hasMarkdownExtension, resolveLocal } from "../../src/paths";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmr-paths-")));
const repo = path.join(base, "repo");
const doc = path.join(repo, "docs", "guide.md");
const outside = path.join(base, "outside", "notes.md");
for (const file of [path.join(repo, "LICENSE"), doc, outside]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
}
fs.mkdirSync(path.join(repo, ".git"));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

it("resolves a root-relative link against the repository root of the shown document", () => {
  expect(resolveLocal("/LICENSE", doc)).toBe(path.join(repo, "LICENSE"));
});

it.each([
  ["a path that exists as given", () => outside, () => outside],
  ["a path found nowhere", () => "/missing.md", () => "/missing.md"],
  ["a link that leaves the repository", () => "/../outside/notes.md", () => "/../outside/notes.md"],
])("keeps %s as given", (_name, target, expected) => {
  expect(resolveLocal(target(), doc)).toBe(expected());
});

it.each([
  ["README.md", true],
  ["notes.MARKDOWN", true],
  ["a.mdx", true],
  ["a.txt", false],
  ["md", false],
])("%s has a Markdown extension: %s", (name, expected) => {
  expect(hasMarkdownExtension(name)).toBe(expected);
});

it.each([
  ["/a%20b.md", "/a b.md"],
  ["/%E0%A4%A", null],
  ["/a%00.md", null],
])("decodes %s as %s", (pathname, expected) => {
  expect(decodePath(pathname)).toBe(expected);
});
