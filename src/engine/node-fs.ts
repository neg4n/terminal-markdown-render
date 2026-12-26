// node:fs in the engine bundle: what watched-file.ts, paths.ts, notice.ts, sync.ts and log.ts ask of it, over the
// runtime's fs calls. A failure throws, or rejects with, a NativeError whose `code` is the errno name, as Node's do.
import { native, NativeError } from "./native";
import type { Native } from "./native";
import type { StatResult } from "./protocol";

export class Stats {
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
  readonly nlink: number;
  readonly uid: number;
  readonly gid: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly birthtimeMs: number;
  readonly #kind: Pick<StatResult, "isFile" | "isDirectory" | "isSymbolicLink">;

  constructor(stat: StatResult) {
    this.dev = stat.dev;
    this.ino = stat.ino;
    this.mode = stat.mode;
    this.nlink = stat.nlink;
    this.uid = stat.uid;
    this.gid = stat.gid;
    this.size = stat.size;
    this.mtimeMs = stat.mtimeMs;
    this.ctimeMs = stat.ctimeMs;
    this.birthtimeMs = stat.birthtimeMs;
    this.#kind = stat;
  }

  get mtime(): Date {
    return new Date(this.mtimeMs);
  }

  isFile(): boolean {
    return this.#kind.isFile;
  }

  isDirectory(): boolean {
    return this.#kind.isDirectory;
  }

  isSymbolicLink(): boolean {
    return this.#kind.isSymbolicLink;
  }
}

type WatchListener = (event: "change" | "rename", filename: string | null) => void;

export interface FSWatcher {
  close(): void;
  on(event: "error", listener: (error: Error) => void): FSWatcher;
}

type StatListener = () => void;

const ENCODINGS = new Set(["utf8", "utf-8"]);

export function createFs(port: () => Native) {
  let nextWatch = 0;
  const changed = new Map<number, () => void>();
  let subscribed = false;
  const watching = (id: number, onChange: () => void): void => {
    if (!subscribed) {
      subscribed = true;
      port().on("fs.changed", ({ id: changedId }) => changed.get(changedId)?.());
    }
    changed.set(id, onChange);
  };
  const unwatch = (id: number): void => {
    if (!changed.delete(id)) return;
    port().call("fs.unwatch", id).catch(() => {});
  };

  // fs.watchFile keeps one watch per path, shared by its listeners, as Node does.
  const fileWatches = new Map<string, { id: number; listeners: StatListener[] }>();

  function existsSync(path: string): boolean {
    return port().sync("fs.exists", path);
  }

  function statSync(path: string): Stats {
    return new Stats(port().sync("fs.statSync", path));
  }

  function realpathSync(path: string): string {
    return port().sync("fs.realpath", path);
  }

  function readdirSync(path: string): string[] {
    return port().sync("fs.readdir", path);
  }

  // The runtime's mkdir always creates missing parents, so only a recursive mkdir is offered.
  function mkdirSync(path: string, options: { recursive: true; mode?: number }): void {
    if (options.recursive !== true) throw new NativeError("ENOTSUP: only a recursive mkdir is offered");
    port().sync("fs.mkdir", path, options.mode ?? 0o777);
  }

  function unlinkSync(path: string): void {
    port().sync("fs.unlink", path);
  }

  // Standard output and error only: log.ts writes its lines to fd 2.
  function writeSync(fd: number, text: string): number {
    if (fd !== 1 && fd !== 2) throw new NativeError(`EBADF: bad file descriptor, write ${fd}`);
    port().call("log", text.replace(/\n$/, "")).catch(() => {});
    return text.length;
  }

  async function stat(path: string): Promise<Stats> {
    return new Stats(await port().call("fs.stat", path));
  }

  async function lstat(path: string): Promise<Stats> {
    return new Stats(await port().call("fs.lstat", path));
  }

  function readFile(path: string): Promise<Uint8Array>;
  function readFile(path: string, encoding: "utf8" | "utf-8"): Promise<string>;
  async function readFile(path: string, encoding?: "utf8" | "utf-8"): Promise<Uint8Array | string> {
    const bytes = await port().readFile(path);
    if (encoding === undefined) return bytes;
    if (!ENCODINGS.has(encoding)) throw new NativeError(`ERR_INVALID_ARG_VALUE: unknown encoding ${encoding}`);
    return new TextDecoder().decode(bytes);
  }

  // A directory watch. A directory that cannot be watched reports an error on the watcher, as Node reports a watch
  // that fails after it started; Node's synchronous throw for a missing directory comes as that error too.
  function watch(path: string, _options: { persistent?: boolean }, listener: WatchListener): FSWatcher {
    const id = (nextWatch += 1);
    const errorListeners: ((error: Error) => void)[] = [];
    let closed = false;
    const watcher: FSWatcher = {
      close() {
        closed = true;
        unwatch(id);
      },
      on(_event, onError) {
        errorListeners.push(onError);
        return watcher;
      },
    };
    watching(id, () => listener("change", null));
    port()
      .call("fs.watchDir", id, path)
      .catch((error: unknown) => {
        changed.delete(id);
        if (closed) return;
        const failure = error instanceof Error ? error : new NativeError(String(error));
        for (const onError of errorListeners) onError(failure);
      });
    return watcher;
  }

  function watchFile(path: string, options: { interval: number }, listener: StatListener): void {
    const existing = fileWatches.get(path);
    if (existing) {
      existing.listeners.push(listener);
      return;
    }
    const id = (nextWatch += 1);
    const watch = { id, listeners: [listener] };
    fileWatches.set(path, watch);
    watching(id, () => {
      for (const each of [...watch.listeners]) each();
    });
    port()
      .call("fs.watchFile", id, path, options.interval)
      .catch(() => {
        // Node's watchFile polls a file that does not exist yet; the runtime answers with an error only when it
        // cannot watch at all, and then the file goes unwatched, as an unreadable file goes unnoticed.
      });
  }

  function unwatchFile(path: string, listener: StatListener): void {
    const watch = fileWatches.get(path);
    if (!watch) return;
    watch.listeners = watch.listeners.filter((kept) => kept !== listener);
    if (watch.listeners.length > 0) return;
    fileWatches.delete(path);
    unwatch(watch.id);
  }

  return {
    Stats,
    existsSync,
    statSync,
    realpathSync,
    readdirSync,
    mkdirSync,
    unlinkSync,
    writeSync,
    watch,
    watchFile,
    unwatchFile,
    promises: { stat, lstat, readFile },
  };
}

const fs = createFs(native);

export default fs;
export const {
  existsSync,
  statSync,
  realpathSync,
  readdirSync,
  mkdirSync,
  unlinkSync,
  writeSync,
  watch,
  watchFile,
  unwatchFile,
  promises,
} = fs;
