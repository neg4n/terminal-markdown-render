import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { FileWatch, readSource } from "../../src/watched-file";

let dir: string;
let file: string;
let watch: FileWatch;
let saves: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-watch-"));
  file = path.join(dir, "README.md");
  fs.writeFileSync(file, "# One\n");
  saves = [];
  // What the app does on a save: read the file again and show it.
  watch = new FileWatch(() => {
    void readSource(file).then((read) => saves.push(read.kind === "source" ? read.source : read.notice.reason));
  });
  watch.follow(file);
});

afterEach(() => {
  watch.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("reports a write to the file once", async () => {
  fs.writeFileSync(file, "# Two\n");
  await vi.waitFor(() => expect(saves).toEqual(["# Two\n"]));
});

it("reports a save that renames a new file over the shown one", async () => {
  const temporary = path.join(dir, ".README.md.tmp");
  fs.writeFileSync(temporary, "# Three\n");
  fs.renameSync(temporary, file);
  await vi.waitFor(() => expect(saves).toEqual(["# Three\n"]));
});

it("does not report a write to another file in the directory", async () => {
  fs.writeFileSync(path.join(dir, "other.md"), "x");
  fs.writeFileSync(file, "# Four\n");
  await vi.waitFor(() => expect(saves).toEqual(["# Four\n"]));
});

// A writer that truncates the file and then writes it again may pause in between: the empty file is not a save.
it("waits out a file emptied and written again, and shows only the full text", async () => {
  const full = "# Refilled\n\n" + "text\n".repeat(100);
  const descriptor = fs.openSync(file, "w");
  setTimeout(() => {
    fs.writeSync(descriptor, full);
    fs.closeSync(descriptor);
  }, 20);
  await vi.waitFor(() => expect(saves.at(-1)).toBe(full));
  expect(saves).not.toContain("");
});

it("reports a file that stays empty", async () => {
  fs.writeFileSync(file, "");
  await vi.waitFor(() => expect(saves).toEqual([""]));
});

it("reads a missing file as a notice", async () => {
  const read = await readSource(path.join(dir, "gone.md"));
  expect(read.kind === "notice" && read.notice.status).toBe(404);
});
