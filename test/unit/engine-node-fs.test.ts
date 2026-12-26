import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createFs } from "../../src/engine/node-fs";
import { NOT_FOUND, readFailure } from "../../src/notice";
import { FakeRuntime } from "./fake-native";

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-node-fs-")));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function setUp() {
  const runtime = new FakeRuntime(fs);
  return { runtime, shim: createFs(() => runtime.native) };
}

function file(name: string, content: string | Uint8Array = "# a\n"): string {
  const target = path.join(dir, name);
  fs.writeFileSync(target, content);
  return target;
}

describe("the engine's node:fs, synchronous calls", () => {
  it("reports whether a path exists", () => {
    const { shim } = setUp();
    expect(shim.existsSync(file("here.md"))).toBe(true);
    expect(shim.existsSync(path.join(dir, "absent.md"))).toBe(false);
  });

  it("stats a file with the numbers and kinds Node reports", () => {
    const { shim } = setUp();
    const target = file("stat.md", "hello");
    const ours = shim.statSync(target);
    const node = fs.statSync(target);
    expect({ ino: ours.ino, size: ours.size, mode: ours.mode, mtimeMs: ours.mtimeMs }).toEqual({
      ino: node.ino,
      size: 5,
      mode: node.mode,
      mtimeMs: node.mtimeMs,
    });
    expect([ours.isFile(), ours.isDirectory()]).toEqual([true, false]);
    expect(shim.statSync(dir).isDirectory()).toBe(true);
  });

  it("throws a missing file's error with code ENOENT, which the kept code reads as not found", () => {
    const { shim } = setUp();
    let failure: unknown;
    try {
      shim.statSync(path.join(dir, "absent.md"));
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: "ENOENT" });
    expect(readFailure(failure)).toBe(NOT_FOUND);
  });

  it("resolves a symbolic link to the real path", () => {
    const { shim } = setUp();
    const target = file("real.md");
    const link = path.join(dir, "link.md");
    fs.symlinkSync(target, link);
    expect(shim.realpathSync(link)).toBe(target);
  });

  it("creates a directory with its missing parents, lists and unlinks", () => {
    const { shim } = setUp();
    const nested = path.join(dir, "a", "b", "c");
    shim.mkdirSync(nested, { recursive: true, mode: 0o700 });
    expect(fs.statSync(nested).isDirectory()).toBe(true);
    fs.writeFileSync(path.join(nested, "x.sock"), "");
    expect(shim.readdirSync(nested)).toEqual(["x.sock"]);
    shim.unlinkSync(path.join(nested, "x.sock"));
    expect(fs.readdirSync(nested)).toEqual([]);
  });

  it("writes a line to standard error as a log call, without its newline", () => {
    const { runtime, shim } = setUp();
    shim.writeSync(2, "terminal-markdown-render: lexing timed out\n");
    expect(runtime.calls("log")).toEqual([["terminal-markdown-render: lexing timed out"]]);
  });
});

describe("the engine's node:fs, promises", () => {
  it("reads a file's bytes as they are on disk", async () => {
    const { shim } = setUp();
    const bytes = new Uint8Array([0xff, 0xfe, 0x23, 0x00, 0x0a, 0x00]);
    await expect(shim.promises.readFile(file("utf16.md", bytes))).resolves.toEqual(bytes);
  });

  it("reads a file as text when asked for utf8", async () => {
    const { shim } = setUp();
    await expect(shim.promises.readFile(file("text.md", "Zażółć"), "utf8")).resolves.toBe("Zażółć");
  });

  it("rejects a read of a missing file with code ENOENT", async () => {
    const { shim } = setUp();
    await expect(shim.promises.readFile(path.join(dir, "absent.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stats asynchronously, and rejects a missing file with code ENOENT", async () => {
    const { shim } = setUp();
    const stats = await shim.promises.stat(file("async.md", "abc"));
    expect([stats.size, stats.isFile()]).toEqual([3, true]);
    await expect(shim.promises.stat(path.join(dir, "absent.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("the engine's node:fs, watches", () => {
  it("calls a directory watcher when the runtime reports its watch changed, until it is closed", async () => {
    const { runtime, shim } = setUp();
    const events: string[] = [];
    const watcher = shim.watch(dir, { persistent: false }, (event) => events.push(event));
    await Promise.resolve();
    const [watchCall] = runtime.calls("fs.watchDir");
    expect(watchCall).toEqual([expect.any(Number), dir]);
    const id = Number(watchCall?.[0]);
    runtime.emit("fs.changed", { id });
    runtime.emit("fs.changed", { id: id + 1000 });
    watcher.close();
    runtime.emit("fs.changed", { id });
    expect(events).toEqual(["change"]);
    expect(runtime.calls("fs.unwatch")).toEqual([[id]]);
  });

  it("reports a directory the runtime cannot watch as an error on the watcher", async () => {
    const { runtime, shim } = setUp();
    runtime.answers.set("fs.watchDir", ([, watched]) => {
      throw new Error(`ENOENT: no such file or directory, watch '${String(watched)}'`);
    });
    const errors: unknown[] = [];
    shim.watch(path.join(dir, "absent"), {}, () => {}).on("error", (error) => errors.push(error));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(errors).toEqual([expect.objectContaining({ code: "ENOENT" })]);
  });

  it("keeps one file watch per path for its listeners, and drops it with the last", async () => {
    const { runtime, shim } = setUp();
    const target = file("watched.md");
    const heard: string[] = [];
    const first = (): void => void heard.push("first");
    const second = (): void => void heard.push("second");
    shim.watchFile(target, { interval: 100 }, first);
    shim.watchFile(target, { interval: 100 }, second);
    await Promise.resolve();
    expect(runtime.calls("fs.watchFile")).toEqual([[expect.any(Number), target, 100]]);
    const id = Number(runtime.calls("fs.watchFile")[0]?.[0]);
    runtime.emit("fs.changed", { id });
    shim.unwatchFile(target, first);
    runtime.emit("fs.changed", { id });
    expect(runtime.calls("fs.unwatch")).toEqual([]);
    shim.unwatchFile(target, second);
    runtime.emit("fs.changed", { id });
    expect(heard).toEqual(["first", "second", "second"]);
    expect(runtime.calls("fs.unwatch")).toEqual([[id]]);
  });
});
