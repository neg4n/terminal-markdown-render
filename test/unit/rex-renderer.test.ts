import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

import * as nativeBinary from "../../src/native-binary";
import { blockRenderer } from "../../src/rex/renderer";

// Which renderer draws a block, on a system that the test makes up.

vi.mock("../../src/native-binary");
const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmr-")));
afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

const binary = path.join(directory, "tmdr");
beforeEach(() => {
  fs.writeFileSync(path.join(directory, "package.json"), "{}");
  fs.writeFileSync(binary, "", { mode: 0o755 });
  // Node resolves a package by its folder's path too.
  vi.mocked(nativeBinary.nativePackage).mockReturnValue({ kind: "supported", name: directory });
});

it("is native where that runs, unless TMDR_RENDERER says otherwise", () => {
  expect(blockRenderer({})).toEqual({ kind: "native", binary });
  expect(blockRenderer({ TMDR_RENDERER: "" })).toEqual({ kind: "native", binary });
  expect(blockRenderer({ TMDR_RENDERER: "native" })).toEqual({ kind: "native", binary });
  expect(blockRenderer({ TMDR_RENDERER: "pixel" })).toEqual({ kind: "pixel" });
  expect(blockRenderer({ TMDR_RENDERER: "gtk" })).toEqual({ kind: "none", reason: "invalid TMDR_RENDERER gtk (pixel, native)" });
});

it("is pixel where native has no package, and says why when native was asked for", () => {
  vi.mocked(nativeBinary.nativePackage).mockReturnValue({ kind: "unsupported", reason: "not on this system" });
  expect(blockRenderer({})).toEqual({ kind: "pixel" });
  expect(blockRenderer({ TMDR_RENDERER: "native" })).toEqual({ kind: "none", reason: "not on this system" });
});

it("is pixel where the package has no binary", () => {
  fs.rmSync(binary);
  expect(blockRenderer({})).toEqual({ kind: "pixel" });
  expect(blockRenderer({ TMDR_RENDERER: "native" })).toMatchObject({ kind: "none", reason: expect.stringContaining("ENOENT") });
});
