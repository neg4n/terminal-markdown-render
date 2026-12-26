// The engine's node:path and node:url against Node's own POSIX functions, on generated paths.
import path from "node:path";
import url from "node:url";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import ours from "../../src/engine/node-path";
import { fileURLToPath, pathToFileURL } from "../../src/engine/node-url";

const node = path.posix;

// Paths built from the pieces the functions treat specially: slashes, dots, dot-dot, names with dots, empty segments.
const piece = fc.constantFrom("/", "//", ".", "..", "a", "b.md", ".git", "c.d.e", "...", "x.", " ", "é");
const anyPath = fc.array(piece, { maxLength: 8 }).map((pieces) => pieces.join(""));
const absolutePath = anyPath.map((written) => `/${written}`);
const runs = { numRuns: 2000 };

describe("the engine's node:path", () => {
  it.each(["normalize", "dirname", "basename", "extname", "isAbsolute"] as const)("%s agrees with Node", (name) => {
    fc.assert(
      fc.property(anyPath, (written) => {
        expect(ours[name](written)).toEqual(node[name](written));
      }),
      runs,
    );
  });

  it("basename with a suffix agrees with Node", () => {
    fc.assert(
      fc.property(anyPath, fc.constantFrom(".md", "md", "a", ".", "b.md", ""), (written, suffix) => {
        expect(ours.basename(written, suffix)).toBe(node.basename(written, suffix));
      }),
      runs,
    );
  });

  it("join agrees with Node", () => {
    fc.assert(
      fc.property(fc.array(anyPath, { maxLength: 4 }), (paths) => {
        expect(ours.join(...paths)).toBe(node.join(...paths));
      }),
      runs,
    );
  });

  // The engine's working directory is the root, so its resolve and relative are Node's from "/".
  it("resolve agrees with Node's from the root", () => {
    fc.assert(
      fc.property(fc.array(anyPath, { maxLength: 4 }), (paths) => {
        expect(ours.resolve(...paths)).toBe(node.resolve("/", ...paths));
      }),
      runs,
    );
  });

  it("relative agrees with Node between absolute paths", () => {
    fc.assert(
      fc.property(absolutePath, absolutePath, (from, to) => {
        expect(ours.relative(from, to)).toBe(node.relative(from, to));
      }),
      runs,
    );
  });

  it("uses / as its separator", () => {
    expect([ours.sep, ours.posix.sep]).toEqual(["/", "/"]);
  });
});

describe("the engine's node:url", () => {
  const nameChar = fc.constantFrom("a", "/", " ", "%", "?", "#", "\\", "\n", "\t", "\r", "é", "😀", "[", "]", "&", ":", ";", "~", "'", '"');
  const fsPath = fc.array(nameChar, { maxLength: 12 }).map((chars) => `/${chars.join("")}`);

  it("pathToFileURL agrees with Node", () => {
    fc.assert(
      fc.property(fsPath, (written) => {
        expect(pathToFileURL(written).href).toBe(url.pathToFileURL(written).href);
      }),
      runs,
    );
  });

  it("fileURLToPath reads back what pathToFileURL wrote, as Node's does", () => {
    fc.assert(
      fc.property(fsPath, (written) => {
        const href = url.pathToFileURL(written).href;
        expect(fileURLToPath(href)).toBe(url.fileURLToPath(href));
      }),
      runs,
    );
  });

  it("refuses a URL of another scheme or with an encoded slash", () => {
    expect(() => fileURLToPath("md://local/a.md")).toThrow();
    expect(() => fileURLToPath("file:///a%2Fb.md")).toThrow();
  });
});
