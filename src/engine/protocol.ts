// The one list of messages between the engine (this TypeScript, bundled into engine.js and run in a hidden WKWebView)
// and the native runtime (packages/tmdr-native). In its crates/tmdr-core/src/engine/, bridge.rs answers every name in
// Calls and SyncCalls and tells.rs sends every name in Events; `tmdr --bridge-selftest` fails when the two sides
// disagree.
//
// Wire format, all UTF-8 JSON:
// - call:  window.webkit.messageHandlers.call.postMessage({ op, args }) resolves with the result or rejects with an
//          error string.
// - sync:  prompt("tmdr-sync", JSON.stringify({ op, args })) returns '{"ok":<result>}' or '{"err":"<message>"}'.
// - event: the runtime evaluates __tmdr.dispatch([{ event, payload }, ...]) in the engine view, in order, from the
//          engine's listening call on; events before it wait in the runtime.
// - file bytes: fetch("tmdr://engine/fs?path=<percent-encoded absolute path>") answers with the file's bytes, or 404.
//
// A failed file operation's error message starts with its errno name and a colon, as Node's messages do
// ("ENOENT: no such file or directory, stat '/a/b.md'"); src/engine/native.ts turns that name into the error's `code`.

import type { ColorScheme } from "../scheme";

/** What the runtime knows when the engine starts. */
export interface Boot {
  /** "preview" draws the file in the terminal; "dump" writes the rendered HTML with dump.write and quits. */
  mode: "preview" | "dump";
  /** Absolute path of the file named on the command line. */
  file: string;
  /** The runtime's pid: the editor socket is named after it. */
  pid: number;
  /** Value of XDG_STATE_HOME, or null. */
  stateHome: string | null;
  home: string;
  tmpdir: string;
  /** The terminal's colours, or the light defaults in dump mode. */
  colors: TerminalColors;
}

/** Colours the terminal reported (OSC 10, 11 and 4), as "#rrggbb"; null for one it did not report, as in pixel. */
export interface TerminalColors {
  foreground: string | null;
  background: string | null;
  /** The 16 ANSI colours, index 0 to 15. */
  palette: (string | null)[];
}

export interface StatResult {
  dev: number;
  ino: number;
  mode: number;
  nlink: number;
  uid: number;
  gid: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
}

/** A failed file operation, shaped like a Node system error so the kept code can read `code`. */
export interface FsError {
  code: "ENOENT" | "ENOTDIR" | "EACCES" | "EPERM" | "EISDIR" | "ELOOP" | "EIO" | string;
  message: string;
}

/** One key binding the runtime acts on without asking the engine. */
export interface Chord {
  /** pixel's key name: "q", "c", "o", "i", "[", "]", "left", "right". */
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Whether it applies while a text field in the page has focus. */
  whileTyping: boolean;
  command: "quit" | "older" | "newer";
}

export type WorkerKind = "lexer" | "mermaid";

export interface Calls {
  /** First call of the engine. The runtime answers once it has the terminal's colours. */
  ready(): Boot;
  /**
   * The engine has registered every listener it needs: the runtime holds all events until this call, then sends
   * them in order. Called once, after ready.
   */
  listening(): void;
  /** Writes the line and a newline to stderr, as it is. */
  log(line: string): void;
  /** Ends the process with this exit code after resetting the terminal. */
  quit(code: number): void;
  /** Dump mode: writes the HTML to stdout. */
  "dump.write"(html: string): void;

  "fs.stat"(path: string): StatResult;
  "fs.lstat"(path: string): StatResult;
  /** Watches a directory; any change in it sends fs.changed with this id. */
  "fs.watchDir"(id: number, path: string): void;
  /** Watches one file's inode and polls its stat every intervalMs; a change sends fs.changed. */
  "fs.watchFile"(id: number, path: string, intervalMs: number): void;
  "fs.unwatch"(id: number): void;

  /**
   * Evaluates a script, a JavaScript expression, in the page view's isolated world and resolves with its value as
   * JSON; when the value is a promise, with the value it settles to.
   */
  "page.eval"(script: string): unknown;
  "page.load"(url: string): void;
  "page.reload"(): void;
  "page.goTo"(index: number): void;
  /**
   * The document that page.ready announced is ready to show: its tabs are drawn. The runtime keeps the last frame on
   * screen from the moment the page view leaves a document until this call.
   */
  "page.present"(): void;

  "nav.decide"(nav: number, allow: boolean): void;

  "serve.html"(task: number, status: number, headers: Record<string, string>, html: string): void;
  "serve.file"(task: number, path: string): void;
  "serve.stopped"(task: number): void;

  /** Opens a hidden worker view on a secure origin with the embedded script of this kind; resolves when it is ready. */
  "worker.open"(id: number, kind: WorkerKind): void;
  /** Evaluates an expression in the worker view and resolves with its value, as page.eval does. */
  "worker.eval"(id: number, script: string): unknown;
  "worker.close"(id: number): void;

  /** Listens on a Unix socket; connections send sync.connected, lines send sync.line. */
  "sync.listen"(path: string): void;
  /** Sends one line (a newline is added) to a client, or to every client when client is null. */
  "sync.send"(client: number | null, line: string): void;
  "sync.drop"(client: number): void;
  "sync.close"(): void;

  /** Bindings the runtime acts on by itself, so q works while the engine is busy. */
  "keys.table"(chords: Chord[]): void;

  "scheme.set"(scheme: ColorScheme): void;
  "title.set"(title: string): void;
  "clipboard.write"(text: string): void;
  "open.external"(url: string): void;
  "open.reveal"(path: string): void;
}

export interface SyncCalls {
  "fs.exists"(path: string): boolean;
  "fs.statSync"(path: string): StatResult;
  /** The canonical path, or an FsError. */
  "fs.realpath"(path: string): string;
  "fs.readdir"(path: string): string[];
  /** Creates the directory and any missing parent, with this mode; an existing directory is no error. */
  "fs.mkdir"(path: string, mode: number): void;
  "fs.unlink"(path: string): void;
  "history.get"(): { active: number; urls: string[] };
  "proc.alive"(pid: number): boolean;
}

export type NavKind = "link" | "backForward" | "reload" | "other";

export interface Events {
  /** The page view asked for an md: URL. Answer with serve.html, serve.file or serve.stopped. */
  serve: { task: number; url: string };
  /** The page view wants to navigate. Answer with nav.decide. */
  "nav.asked": { nav: number; url: string; kind: NavKind; newWindow: boolean };
  /** A navigation of the page view to another document started; a same-document one sends nav.inPage only. */
  "nav.started": Record<string, never>;
  "nav.committed": { url: string };
  /** A navigation of the page view to another document failed or was cancelled before it committed. */
  "nav.failed": { url: string };
  "nav.inPage": { url: string };
  "page.ready": { url: string };
  "page.loaded": Record<string, never>;
  /** The page came back from WebKit's page cache without a request; serve it again. */
  "page.restored": { url: string };
  command: { command: "older" | "newer" };
  input: { kind: "mouseUp" | "rawKeyDown" | "mouseWheel" };
  colors: TerminalColors;
  "fs.changed": { id: number };
  "sync.connected": { client: number };
  "sync.line": { client: number; line: string };
  "sync.closed": { client: number };
  "worker.gone": { id: number };
}

export const CALLS = [
  "ready", "listening", "log", "quit", "dump.write",
  "fs.stat", "fs.lstat", "fs.watchDir", "fs.watchFile", "fs.unwatch",
  "page.eval", "page.load", "page.reload", "page.goTo", "page.present",
  "nav.decide",
  "serve.html", "serve.file", "serve.stopped",
  "worker.open", "worker.eval", "worker.close",
  "sync.listen", "sync.send", "sync.drop", "sync.close",
  "keys.table",
  "scheme.set", "title.set", "clipboard.write", "open.external", "open.reveal",
] as const satisfies readonly (keyof Calls)[];

export const SYNC_CALLS = [
  "fs.exists", "fs.statSync", "fs.realpath", "fs.readdir", "fs.mkdir", "fs.unlink", "history.get", "proc.alive",
] as const satisfies readonly (keyof SyncCalls)[];

export const EVENTS = [
  "serve", "nav.asked", "nav.started", "nav.committed", "nav.failed", "nav.inPage", "page.ready", "page.loaded",
  "page.restored", "command", "input", "colors", "fs.changed", "sync.connected", "sync.line", "sync.closed", "worker.gone",
] as const satisfies readonly (keyof Events)[];

// A name added to Calls, SyncCalls or Events but not to its list above fails the type check here.
type Complete<Names, Listed> = [Exclude<Names, Listed>] extends [never] ? true : Exclude<Names, Listed>;
export const LISTS_ARE_COMPLETE: [
  Complete<keyof Calls, (typeof CALLS)[number]>,
  Complete<keyof SyncCalls, (typeof SYNC_CALLS)[number]>,
  Complete<keyof Events, (typeof EVENTS)[number]>,
] = [true, true, true];
