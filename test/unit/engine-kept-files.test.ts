// The kept code that imports node:fs (watched-file.ts, paths.ts, notice.ts), run over the engine's node:fs and a fake
// runtime instead of Node's fs, as the engine bundle runs it.
import type fsModule from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import type { FakeRuntime } from "./fake-native";

interface Held {
  runtime?: FakeRuntime;
  real?: typeof fsModule;
}

const held = vi.hoisted((): Held => ({}));

vi.mock("node:fs", async () => {
  const real = await vi.importActual<typeof fsModule>("node:fs");
  const { FakeRuntime } = await import("./fake-native");
  const { createFs } = await import("../../src/engine/node-fs");
  const runtime = new FakeRuntime(real);
  held.runtime = runtime;
  held.real = real;
  return { default: createFs(() => runtime.native) };
});

const { readSource, FileWatch } = await import("../../src/watched-file");
const { resolveLocal } = await import("../../src/paths");

function the<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("the node:fs mock did not run");
  return value;
}

const runtime = the(held.runtime);
const fs = the(held.real);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-kept-")));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("watched-file.ts over the engine's node:fs", () => {
  it("reads a UTF-16 file through the runtime and decodes it", async () => {
    const target = path.join(dir, "utf16.md");
    fs.writeFileSync(target, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# Zażółć\n", "utf16le")]));
    const read = await readSource(target);
    expect(read).toMatchObject({ kind: "source", source: "# Zażółć\n" });
  });

  it("answers a missing file with the not-found notice", async () => {
    const read = await readSource(path.join(dir, "absent.md"));
    expect(read).toMatchObject({ kind: "notice", notice: { status: 404 } });
  });

  it("reports a save once the runtime says the watched file changed, and nothing when it did not", async () => {
    const target = path.join(dir, "saved.md");
    fs.writeFileSync(target, "# one\n");
    let saves = 0;
    const watch = new FileWatch(() => (saves += 1));
    expect(watch.follow(target)).toEqual({ kind: "opened", real: target });
    await vi.waitFor(() => expect(runtime.calls("fs.watchFile")).toHaveLength(1));
    const fileWatch = Number(runtime.calls("fs.watchFile")[0]?.[0]);
    expect(runtime.calls("fs.watchDir")).toEqual([[expect.any(Number), dir]]);

    runtime.emit("fs.changed", { id: fileWatch });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(saves).toBe(0);

    fs.writeFileSync(target, "# two, longer\n");
    runtime.emit("fs.changed", { id: fileWatch });
    await vi.waitFor(() => expect(saves).toBe(1));
    watch.close();
    expect(runtime.calls("fs.unwatch")).toHaveLength(2);
  });
});

describe("paths.ts over the engine's node:fs", () => {
  it("finds a link written from the repository root", () => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    fs.mkdirSync(path.join(repo, "docs", "deep"), { recursive: true });
    fs.writeFileSync(path.join(repo, "docs", "guide.md"), "");
    const shown = path.join(repo, "docs", "deep", "page.md");
    expect(resolveLocal("/docs/guide.md", shown)).toBe(path.join(repo, "docs", "guide.md"));
    expect(resolveLocal("/docs/absent.md", shown)).toBe("/docs/absent.md");
  });
});
