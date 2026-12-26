import type fs from "node:fs";

import { createNative, SYNC_PROMPT } from "../../src/engine/native";
import type { Native, NativeHost } from "../../src/engine/native";
import type { Events, StatResult } from "../../src/engine/protocol";

export interface Sent {
  op: string;
  args: readonly unknown[];
}

// A runtime for the engine's port, over the wire format of protocol.ts. File operations run on the real file system,
// and a failure is answered with Node's own error message, which starts with the errno name as the runtime's does.
// Anything else is recorded, and answered by `answers` when the test gives an answer. It takes Node's fs as an argument
// so a test that replaces node:fs with the engine's module can still hand it the real one.
export class FakeRuntime {
  readonly sent: Sent[] = [];
  readonly answers = new Map<string, (args: readonly unknown[]) => unknown>();
  readonly native: Native;
  #dispatch: ((batch: unknown) => void) | null = null;

  readonly #fs: typeof fs;

  constructor(files: typeof fs) {
    this.#fs = files;
    const host: NativeHost = {
      post: async ({ op, args }) => {
        this.sent.push({ op, args });
        return this.#answer(op, args);
      },
      prompt: (message, text) => {
        if (message !== SYNC_PROMPT) return null;
        const { op, args }: { op: string; args: unknown[] } = JSON.parse(text);
        this.sent.push({ op, args });
        try {
          return JSON.stringify({ ok: this.#answer(op, args) ?? null });
        } catch (error) {
          return JSON.stringify({ err: error instanceof Error ? error.message : String(error) });
        }
      },
      fetch: async (url) => {
        const path = new URL(url).searchParams.get("path") ?? "";
        try {
          return new Response(this.#fs.readFileSync(path));
        } catch {
          return new Response(null, { status: 404 });
        }
      },
      expose: (dispatch) => {
        this.#dispatch = dispatch;
      },
    };
    this.native = createNative(host);
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    this.dispatch([{ event, payload }]);
  }

  dispatch(batch: unknown): void {
    if (!this.#dispatch) throw new Error("the port exposed no dispatcher");
    this.#dispatch(batch);
  }

  calls(op: string): (readonly unknown[])[] {
    return this.sent.filter((sent) => sent.op === op).map((sent) => sent.args);
  }

  #answer(op: string, args: readonly unknown[]): unknown {
    const given = this.answers.get(op);
    if (given) return given(args);
    const [path] = args;
    const fs = this.#fs;
    switch (op) {
      case "fs.exists":
        return fs.existsSync(String(path));
      case "fs.stat":
      case "fs.statSync":
        return statResult(fs.statSync(String(path)));
      case "fs.lstat":
        return statResult(fs.lstatSync(String(path)));
      case "fs.realpath":
        return fs.realpathSync(String(path));
      case "fs.readdir":
        return fs.readdirSync(String(path));
      case "fs.mkdir":
        fs.mkdirSync(String(path), { recursive: true, mode: Number(args[1]) });
        return null;
      case "fs.unlink":
        fs.unlinkSync(String(path));
        return null;
      default:
        return null;
    }
  }
}

export function statResult(stats: fs.Stats): StatResult {
  const { dev, ino, mode, nlink, uid, gid, size, mtimeMs, ctimeMs, birthtimeMs } = stats;
  return {
    dev,
    ino,
    mode,
    nlink,
    uid,
    gid,
    size,
    mtimeMs,
    ctimeMs,
    birthtimeMs,
    isFile: stats.isFile(),
    isDirectory: stats.isDirectory(),
    isSymbolicLink: stats.isSymbolicLink(),
  };
}
