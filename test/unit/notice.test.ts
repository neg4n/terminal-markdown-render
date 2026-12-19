import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, expect, it } from "vitest";

import { NestingTooDeep } from "../../src/nesting";
import { NOT_FOUND, noticePage, renderFailure, servingProblem } from "../../src/notice";
import { COLORS, parse } from "./page";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-notice-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

it("serves a file that exists and fits", async () => {
  const file = path.join(dir, "ok.md");
  fs.writeFileSync(file, "# ok\n");
  expect(await servingProblem(file, 1024)).toBeNull();
});

it.each([
  ["a missing file", () => path.join(dir, "missing.md"), 404],
  ["a path below a file", () => (fs.writeFileSync(path.join(dir, "a.md"), ""), path.join(dir, "a.md", "x")), 404],
  ["a directory", () => dir, 403],
  ["a file over the limit", () => (fs.writeFileSync(path.join(dir, "big.md"), "x".repeat(2048)), path.join(dir, "big.md")), 413],
])("answers %s with a %i notice", async (_name, target, status) => {
  expect((await servingProblem(target(), 1024))?.status).toBe(status);
});

it("names the file and the reason, with the file name escaped", () => {
  const doc = parse(noticePage("/docs/<b>.md", NOT_FOUND.reason, COLORS));
  expect(doc.querySelector("h1")?.textContent).toBe("<b>.md");
  expect(doc.body.textContent).toContain("The file does not exist.");
  expect(doc.querySelector("b")).toBeNull();
});

it("tells a document nested too deeply apart from other render failures", () => {
  expect(renderFailure(new NestingTooDeep()).reason).toMatch(/nested too deeply/);
  expect(renderFailure(new Error("boom")).reason).toMatch(/boom/);
});
