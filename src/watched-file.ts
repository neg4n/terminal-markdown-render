import fs from "node:fs";
import path from "node:path";

import { anyRequest, Coalesced } from "./coalesce";
import { MAX_MARKDOWN_BYTES, readFailure, servingStats } from "./notice";
import type { Notice } from "./notice";
import { decodeSource } from "./source";

export interface FileStat {
  readonly key: string;
  readonly ino: number;
  readonly size: number;
}

const UNREADABLE: FileStat = { key: "unreadable", ino: -1, size: -1 };
const POLL_MS = 100;
const READS = 3;

interface SettlePolicy {
  everyMs: number;
  quietMs: number;
  quietOnceEmptyMs: number;
  atMostMs: number;
}

const SETTLE: SettlePolicy = { everyMs: 5, quietMs: 5, quietOnceEmptyMs: 40, atMostMs: 150 };

export type SourceRead =
  | { kind: "source"; source: string; stat: FileStat }
  | { kind: "notice"; notice: Notice; stat: FileStat };

export async function readSource(target: string): Promise<SourceRead> {
  for (let reads = 1; ; reads += 1) {
    const checked = await servingStats(target, MAX_MARKDOWN_BYTES);
    if (checked.kind === "problem") return { kind: "notice", notice: checked.notice, stat: await statOf(target) };
    const stat = fileStat(checked.stats);
    let source: string;
    try {
      source = decodeSource(await fs.promises.readFile(target));
    } catch (error) {
      return { kind: "notice", notice: readFailure(error), stat };
    }
    if (reads === READS || (await statOf(target)).key === stat.key) return { kind: "source", source, stat };
  }
}

export type Retargeted = { kind: "retargeted"; real: string } | { kind: "unchanged" };

export type Followed = { kind: "opened"; real: string } | Retargeted;

export class FileWatch {
  readonly #onSaved: () => void;
  #path: string | null = null;
  #real: string | null = null;
  #seen: FileStat = UNREADABLE;
  readonly #directories = new Map<string, fs.FSWatcher>();
  readonly #checks = new Coalesced<void>(() => this.#check(), anyRequest);

  constructor(onSaved: () => void) {
    this.#onSaved = onSaved;
  }

  get path(): string | null {
    return this.#path;
  }

  get real(): string | null {
    return this.#real;
  }

  follow(target: string): Followed {
    if (target === this.#path) return this.retarget();
    if (this.#path !== null) fs.unwatchFile(this.#path, this.#checkByOwnStat);
    this.#path = target;
    const real = realpath(target);
    this.#real = real;
    this.#seen = fileStatSync(target);
    this.#watchDirectories();
    fs.watchFile(target, { interval: POLL_MS }, this.#checkByOwnStat);
    return { kind: "opened", real };
  }

  retarget(): Retargeted {
    if (this.#path === null) return { kind: "unchanged" };
    const real = realpath(this.#path);
    if (real === this.#real) return { kind: "unchanged" };
    this.#real = real;
    this.#watchDirectories();
    return { kind: "retargeted", real };
  }

  recheckSince(stat: FileStat): void {
    this.#seen = stat;
    this.#checks.request();
  }

  readonly #checkByOwnStat = (): void => {
    this.#checks.request();
  };

  async #check(): Promise<void> {
    const target = this.#path;
    if (target === null) return;
    const stat = await statOf(target);
    if (target !== this.#path || stat.key === this.#seen.key) return;
    const settled = await settledStat(target, stat, this.#seen);
    if (target !== this.#path || settled.key === this.#seen.key) return;
    this.#seen = settled;
    this.#onSaved();
  }

  // The directory, not the file: an editor that saves by renaming a new file over the old one replaces the file a
  // watcher on it would follow. Any event checks, whatever file it names: platforms differ in the name they report,
  // some report none, and on a volume that ignores case the name on disk can differ from the one the file was opened
  // by.
  #watchDirectories(): void {
    const wanted = new Set<string>();
    for (const target of [this.#path, this.#real]) {
      if (target) wanted.add(path.dirname(target));
    }
    for (const [directory, watcher] of this.#directories) {
      if (wanted.has(directory)) continue;
      watcher.close();
      this.#directories.delete(directory);
    }
    for (const directory of wanted) {
      if (!this.#directories.has(directory)) this.#watchDirectory(directory);
    }
  }

  #watchDirectory(directory: string): void {
    let watcher: fs.FSWatcher;
    try {
      watcher = fs.watch(directory, { persistent: false }, this.#checkByOwnStat);
    } catch {
      return;
    }
    watcher.on("error", () => {
      watcher.close();
      if (this.#directories.get(directory) === watcher) this.#directories.delete(directory);
    });
    this.#directories.set(directory, watcher);
  }

  close(): void {
    if (this.#path !== null) fs.unwatchFile(this.#path, this.#checkByOwnStat);
    this.#path = null;
    this.#real = null;
    for (const watcher of this.#directories.values()) watcher.close();
    this.#directories.clear();
  }
}

// A writer that truncates a file and writes it again may pause between writes, so a file that is empty, or that has
// become shorter in place, waits longer for the rest.
async function settledStat(target: string, first: FileStat, seen: FileStat): Promise<FileStat> {
  let stat = first;
  let truncated = first.size === 0 || (first.ino === seen.ino && first.size < seen.size);
  let quiet = 0;
  for (let waited = 0; waited < SETTLE.atMostMs; waited += SETTLE.everyMs) {
    await new Promise((resolve) => setTimeout(resolve, SETTLE.everyMs));
    const next = await statOf(target);
    quiet = next.key === stat.key ? quiet + SETTLE.everyMs : 0;
    stat = next;
    truncated ||= stat.size === 0;
    if (quiet >= (truncated ? SETTLE.quietOnceEmptyMs : SETTLE.quietMs)) break;
  }
  return stat;
}

async function statOf(target: string): Promise<FileStat> {
  try {
    return fileStat(await fs.promises.stat(target));
  } catch {
    return UNREADABLE;
  }
}

function fileStatSync(target: string): FileStat {
  try {
    return fileStat(fs.statSync(target));
  } catch {
    return UNREADABLE;
  }
}

function fileStat({ dev, ino, mode, uid, gid, size, mtimeMs, ctimeMs, birthtimeMs }: fs.Stats): FileStat {
  return { key: [dev, ino, mode, uid, gid, size, mtimeMs, ctimeMs, birthtimeMs].join(":"), ino, size };
}

function realpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}
