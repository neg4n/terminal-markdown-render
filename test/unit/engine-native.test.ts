import { describe, expect, it, vi } from "vitest";

import { createNative, NativeError, SYNC_PROMPT } from "../../src/engine/native";
import type { NativeHost } from "../../src/engine/native";

function host(overrides: Partial<NativeHost> = {}): NativeHost & { dispatch(batch: unknown): void } {
  let dispatch: (batch: unknown) => void = () => {
    throw new Error("nothing exposed");
  };
  return {
    post: async () => null,
    prompt: () => null,
    fetch: async () => new Response(null, { status: 404 }),
    expose: (exposed) => {
      dispatch = exposed;
    },
    dispatch: (batch) => dispatch(batch),
    ...overrides,
  };
}

describe("native.call", () => {
  it("posts the op and its arguments and resolves with the answer", async () => {
    const posted: unknown[] = [];
    const native = createNative(
      host({
        post: async (message) => {
          posted.push(message);
          return { mode: "dump", file: "/a.md" };
        },
      }),
    );
    await expect(native.call("fs.watchFile", 3, "/a.md", 100)).resolves.toEqual({ mode: "dump", file: "/a.md" });
    expect(posted).toEqual([{ op: "fs.watchFile", args: [3, "/a.md", 100] }]);
  });

  it.each([
    ["an error string", "ENOENT: no such file or directory, stat '/x'"],
    ["an Error", new Error("ENOENT: no such file or directory, stat '/x'")],
  ])("turns a rejection with %s into an error whose code is the errno name", async (_name, reason) => {
    const native = createNative(host({ post: () => Promise.reject(reason) }));
    const failure = await native.call("fs.stat", "/x").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NativeError);
    expect(failure).toMatchObject({ code: "ENOENT", message: "ENOENT: no such file or directory, stat '/x'" });
  });

  it("gives an error with no errno name no code", async () => {
    const native = createNative(host({ post: () => Promise.reject("the page view is gone") }));
    await expect(native.call("page.eval", "1")).rejects.toMatchObject({ code: undefined });
  });
});

describe("native.sync", () => {
  it("asks through prompt with the op and its arguments, and returns the ok value", () => {
    const prompt = vi.fn((_message: string, _text: string) => JSON.stringify({ ok: { active: 1, urls: ["md://local/a.md"] } }));
    const native = createNative(host({ prompt }));
    expect(native.sync("history.get")).toEqual({ active: 1, urls: ["md://local/a.md"] });
    expect(prompt).toHaveBeenCalledWith(SYNC_PROMPT, JSON.stringify({ op: "history.get", args: [] }));
  });

  it("returns a false or null ok value as it is", () => {
    expect(createNative(host({ prompt: () => '{"ok":false}' })).sync("fs.exists", "/x")).toBe(false);
    expect(createNative(host({ prompt: () => '{"ok":null}' })).sync("fs.unlink", "/x")).toBeNull();
  });

  it("throws the err message as an error with its errno name as code", () => {
    const native = createNative(host({ prompt: () => JSON.stringify({ err: "EACCES: permission denied, realpath '/x'" }) }));
    expect(() => native.sync("fs.realpath", "/x")).toThrow(expect.objectContaining({ code: "EACCES" }));
  });

  it.each([
    ["no answer", null],
    ["an answer with neither ok nor err", "{}"],
  ])("throws on %s", (_name, reply) => {
    const native = createNative(host({ prompt: () => reply }));
    expect(() => native.sync("fs.exists", "/x")).toThrow(NativeError);
  });
});

describe("native.on", () => {
  it("delivers a batch in order, each event to its own listeners", () => {
    const fake = host();
    const native = createNative(fake);
    const heard: string[] = [];
    native.on("fs.changed", ({ id }) => heard.push(`changed ${id}`));
    native.on("page.ready", ({ url }) => heard.push(`ready ${url}`));
    fake.dispatch([
      { event: "fs.changed", payload: { id: 1 } },
      { event: "page.ready", payload: { url: "md://local/a.md" } },
      { event: "fs.changed", payload: { id: 2 } },
    ]);
    expect(heard).toEqual(["changed 1", "ready md://local/a.md", "changed 2"]);
  });

  it("stops delivering to a listener that was removed", () => {
    const fake = host();
    const native = createNative(fake);
    const heard: number[] = [];
    const stop = native.on("fs.changed", ({ id }) => heard.push(id));
    fake.dispatch([{ event: "fs.changed", payload: { id: 1 } }]);
    stop();
    fake.dispatch([{ event: "fs.changed", payload: { id: 2 } }]);
    expect(heard).toEqual([1]);
  });

  it("keeps delivering the batch past a listener that throws, and throws its error later on its own", () => {
    const fake = host();
    const native = createNative(fake);
    const heard: number[] = [];
    native.on("fs.changed", () => {
      throw new Error("listener failed");
    });
    native.on("fs.changed", ({ id }) => heard.push(id));
    const later: VoidFunction[] = [];
    const microtask = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((callback) => later.push(callback));
    try {
      fake.dispatch([{ event: "fs.changed", payload: { id: 1 } }]);
    } finally {
      microtask.mockRestore();
    }
    expect(heard).toEqual([1]);
    expect(later).toHaveLength(1);
    expect(() => later[0]?.()).toThrow("listener failed");
  });

  it.each([
    ["an event name the protocol does not list", [{ event: "page.exploded", payload: {} }]],
    ["something other than a list", { event: "fs.changed", payload: { id: 1 } }],
    ["an entry without an event name", [{ payload: {} }]],
  ])("rejects %s", (_name, batch) => {
    const fake = host();
    createNative(fake);
    expect(() => fake.dispatch(batch)).toThrow(TypeError);
  });
});

describe("native.readFile", () => {
  it("fetches the file's bytes by its percent-encoded path", async () => {
    const urls: string[] = [];
    const native = createNative(
      host({
        fetch: async (url) => {
          urls.push(url);
          return new Response(new Uint8Array([0xff, 0xfe, 0x41, 0x00]));
        },
      }),
    );
    await expect(native.readFile("/a b/ü#?.md")).resolves.toEqual(new Uint8Array([0xff, 0xfe, 0x41, 0x00]));
    expect(urls).toEqual([`tmdr://engine/fs?path=${encodeURIComponent("/a b/ü#?.md")}`]);
  });

  it("rejects with ENOENT when the runtime answers 404", async () => {
    const native = createNative(host());
    await expect(native.readFile("/missing.md")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
