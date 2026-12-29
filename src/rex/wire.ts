import path from "node:path";

// All that is known here of Rex's plugin protocol: its member names, its numbers and the bytes of a terminal
// connection. Rex does not document it. Only revision 69, of Rex 1.1.0-preview.4, was tried.

const REVISION = 69;
export const TOO_OLD = "needs Rex 1.1.0-preview.4 or later";

export type BlockId = string & { readonly __brand: "BlockId" };
// Absolute.
export type FilePath = string & { readonly __brand: "FilePath" };

export interface Place {
  readonly file: FilePath;
  // From 1.
  readonly line: number;
}

export interface TerminalSize {
  readonly columns: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
}

export interface TerminalRequest {
  readonly block: BlockId;
  readonly stream: number;
  readonly token: Uint8Array;
  readonly size: TerminalSize;
  readonly env: Readonly<Record<string, string>>;
}

export type Call =
  | { readonly method: "open"; readonly file: FilePath | null }
  | { readonly method: "scroll_to_line"; readonly line: number }
  | { readonly method: "where" };

export type RefusalCode = "not_found" | "conflict" | "invalid_input" | "internal";

export type Answer =
  | { readonly kind: "done" }
  | { readonly kind: "declined" }
  | { readonly kind: "where"; readonly place: Place | null }
  | { readonly kind: "refused"; readonly code: RefusalCode; readonly message: string };

export type Request =
  | { readonly kind: "ping" }
  | { readonly kind: "create"; readonly block: BlockId; readonly file: FilePath | null }
  | { readonly kind: "restore"; readonly block: BlockId; readonly file: FilePath | null; readonly dir: string | null }
  | { readonly kind: "snapshot"; readonly block: BlockId; readonly dir: string }
  | { readonly kind: "close"; readonly block: BlockId }
  | { readonly kind: "terminal"; readonly terminal: TerminalRequest }
  | { readonly kind: "call"; readonly block: BlockId; readonly call: Call }
  | { readonly kind: "unusable"; readonly code: RefusalCode; readonly why: string };

export type FromRex =
  | { readonly kind: "hello"; readonly revision: number; readonly endpoint: string }
  | { readonly kind: "request"; readonly id: number; readonly body: Request }
  | { readonly kind: "cancel"; readonly block: BlockId; readonly stream: number }
  | { readonly kind: "event"; readonly block: BlockId; readonly seq: number }
  | { readonly kind: "shutdown"; readonly graceMs: number }
  | { readonly kind: "unreadable"; readonly why: string }
  | { readonly kind: "ignored" };

// Why a terminal connection ended.
export type Ending =
  | { readonly kind: "done" }
  | { readonly kind: "stopped" }
  | { readonly kind: "canceled" }
  | { readonly kind: "lost" }
  | { readonly kind: "failed"; readonly message: string };

export type ToRex =
  | { readonly kind: "welcome"; readonly revision: number; readonly version: string }
  | { readonly kind: "answer"; readonly id: number; readonly answer: Answer }
  | { readonly kind: "ack"; readonly block: BlockId; readonly seq: number }
  | { readonly kind: "scrolled"; readonly block: BlockId; readonly seq: number; readonly place: Place }
  | { readonly kind: "checkpoint"; readonly block: BlockId; readonly seq: number }
  | {
      readonly kind: "terminal-closed";
      readonly block: BlockId;
      readonly stream: number;
      readonly delivered: number;
      readonly ending: Ending;
    }
  | { readonly kind: "bye"; readonly reason: string };

export function chooseRevision(offered: number): number | null {
  return offered < REVISION ? null : REVISION;
}

export function isFilePath(value: unknown): value is FilePath {
  return typeof value === "string" && path.isAbsolute(value) && !value.includes("\0");
}

function isBlockId(value: unknown): value is BlockId {
  return typeof value === "string" && value !== "";
}

type Members = Readonly<Record<string, unknown>>;

function isMembers(value: unknown): value is Members {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class Unusable extends Error {
  constructor(
    message: string,
    readonly code: RefusalCode = "invalid_input",
  ) {
    super(message);
  }
}

export function parse(line: string): FromRex {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return { kind: "unreadable", why: "a line that is not JSON" };
  }
  if (!isMembers(message) || typeof message.type !== "string") return { kind: "ignored" };
  // It carries the id of a request that Rex gave up on. That request was answered when it was read.
  if (message.type === "cancel") return { kind: "ignored" };
  try {
    if (typeof message.id === "number") return { kind: "request", id: message.id, body: request(message.type, message) };
    return notification(message.type, message);
  } catch (error) {
    if (!(error instanceof Unusable)) throw error;
    return typeof message.id === "number"
      ? { kind: "request", id: message.id, body: { kind: "unusable", code: error.code, why: error.message } }
      : { kind: "unreadable", why: `${message.type}: ${error.message}` };
  }
}

function notification(type: string, message: Members): FromRex {
  switch (type) {
    case "hello":
      return { kind: "hello", revision: whole(message, "api_revision"), endpoint: text(message, "data_endpoint") };
    case "data.cancel":
      return { kind: "cancel", block: block(message), stream: whole(message, "stream_id") };
    case "block.event":
      return { kind: "event", block: block(message), seq: whole(message, "seq") };
    case "shutdown":
      // Rex leaves out a grace of 0.
      return { kind: "shutdown", graceMs: message.grace_ms === undefined ? 0 : whole(message, "grace_ms") };
    default:
      return { kind: "ignored" };
  }
}

function request(type: string, message: Members): Request {
  switch (type) {
    case "ping":
      return { kind: "ping" };
    case "block.create":
      return { kind: "create", block: block(message), file: chosenFile(message) };
    case "block.restore":
      return {
        kind: "restore",
        block: block(message),
        file: chosenFile(message),
        dir: message.dir === undefined ? null : text(message, "dir"),
      };
    case "block.snapshot":
      return { kind: "snapshot", block: block(message), dir: text(message, "dir") };
    case "block.close":
      return { kind: "close", block: block(message) };
    case "terminal.open":
      return { kind: "terminal", terminal: terminal(message) };
    case "block.call":
      return { kind: "call", block: block(message), call: call(text(message, "method"), members(message, "args")) };
    default:
      throw new Unusable(`unknown request ${type}`, "not_found");
  }
}

function call(method: string, args: Members): Call {
  switch (method) {
    case "open":
      return { method, file: openedFile(args) };
    case "scroll_to_line":
      return { method, line: whole(args, "line", 1) };
    case "where":
      return { method };
    default:
      throw new Unusable(`unknown method ${method}`, "not_found");
  }
}

function chosenFile(message: Members): FilePath | null {
  const file = members(message, "options").path;
  if (file === undefined || file === null) return null;
  if (!isFilePath(file)) throw new Unusable("path must be an absolute path");
  return file;
}

function openedFile(args: Members): FilePath | null {
  const { items } = args;
  if (!Array.isArray(items)) throw new Unusable("items must be a list");
  const item: unknown = items[args.index === undefined ? 0 : whole(args, "index")];
  if (!isMembers(item)) throw new Unusable("there is no item at index");
  return item.kind === "file" && isFilePath(item.path) ? item.path : null;
}

function terminal(message: Members): TerminalRequest {
  const size = members(message, "size");
  return {
    block: block(message),
    stream: whole(message, "stream_id"),
    token: Buffer.from(text(message, "token"), "base64url"),
    size: {
      columns: whole(size, "columns", 1),
      rows: whole(size, "rows", 1),
      cellWidth: whole(size, "cell_width"),
      cellHeight: whole(size, "cell_height"),
    },
    env: variables(message.env),
  };
}

function variables(list: unknown): Record<string, string> {
  if (!Array.isArray(list)) return {};
  return Object.fromEntries(
    list
      .filter((entry: unknown) => typeof entry === "string")
      .filter((entry) => entry.includes("="))
      .map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]),
  );
}

function block(message: Members): BlockId {
  const id = message.block_id;
  if (!isBlockId(id)) throw new Unusable("block_id must be a string");
  return id;
}

function text(from: Members, name: string): string {
  const value = from[name];
  if (typeof value !== "string") throw new Unusable(`${name} must be a string`);
  return value;
}

function whole(from: Members, name: string, least = 0): number {
  const value = from[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < least) {
    throw new Unusable(`${name} must be a whole number from ${least}`);
  }
  return value;
}

function members(from: Members, name: string): Members {
  const value = from[name] ?? {};
  if (!isMembers(value)) throw new Unusable(`${name} must be an object`);
  return value;
}

export function encode(message: ToRex): string {
  return JSON.stringify(outgoing(message));
}

function outgoing(message: ToRex): Members {
  switch (message.kind) {
    case "welcome":
      return { type: "welcome", api_revision: message.revision, version: message.version, creators: [CREATOR] };
    case "answer":
      return { type: "reply", id: message.id, ...result(message.answer) };
    case "ack":
      return { type: "ack", block_id: message.block, seq: message.seq };
    case "scrolled":
      return action(message.block, message.seq, {
        type: "event",
        payload: { name: "scrolled", payload: { file: message.place.file, line: message.place.line } },
      });
    case "checkpoint":
      return action(message.block, message.seq, { type: "checkpoint" });
    case "terminal-closed":
      return {
        type: "data.closed",
        block_id: message.block,
        stream_id: message.stream,
        count: message.delivered,
        ...ended(message.ending),
      };
    case "bye":
      return { type: "bye", reason: message.reason };
  }
}

function action(id: BlockId, seq: number, what: Members): Members {
  return { type: "block.action", block_id: id, seq, action: what };
}

function result(answer: Answer): Members {
  switch (answer.kind) {
    case "done":
      return { result: {} };
    case "declined":
      return { result: { declined: true } };
    case "where":
      return { result: answer.place === null ? { file: null } : { file: answer.place.file, line: answer.place.line } };
    case "refused":
      return { error: { code: answer.code, message: answer.message } };
  }
}

function ended(ending: Ending): Members {
  switch (ending.kind) {
    case "done":
      return { code: 0, message: "", terminal_result: "done" };
    case "stopped":
      return { code: 0, message: "", terminal_result: "stopped" };
    case "canceled":
      return { code: 1, message: "canceled", terminal_result: "failed" };
    case "lost":
      return { code: 0, message: "EOF", terminal_result: "failed" };
    case "failed":
      return { code: 0, message: ending.message, terminal_result: "failed" };
  }
}

const TITLE = "Markdown preview";
const DESCRIPTION = "Shows a Markdown file as a page.";

const CREATOR = {
  name: "com.neg4n.tmdr",
  title: TITLE,
  description: DESCRIPTION,
  flavors: [
    {
      name: "preview",
      title: TITLE,
      description: DESCRIPTION,
      ui: ["terminal"],
      open: [{ types: ["text/markdown"] }],
      options_schema: {
        type: "object",
        properties: { path: { type: "string", description: "The absolute path of the file to show." } },
      },
    },
  ],
  api: {
    methods: {
      open: {
        description: "Shows the item at index. Declines what is not a file.",
        input_schema: {
          type: "object",
          properties: { items: { type: "array", items: { type: "object" } }, index: { type: "integer" } },
          required: ["items"],
        },
      },
      scroll_to_line: {
        description: "Puts a line of the Markdown source at the top of the page. The first line is 1.",
        input_schema: { type: "object", properties: { line: { type: "integer", minimum: 1 } }, required: ["line"] },
      },
      where: { description: "The file on the page, and the source line at its top. file is null when none is open." },
    },
    events: { scrolled: { description: "The reader scrolled: the file, and the source line at the top." } },
  },
};

// A terminal connection starts with this. Then Rex sends frames, and the plugin sends what the terminal should show.
export function handshake(token: Uint8Array): Uint8Array {
  return Buffer.concat([Uint8Array.of(1), token]);
}

export type Frame =
  | { readonly kind: "input"; readonly bytes: Uint8Array }
  | { readonly kind: "resize"; readonly size: TerminalSize };

const HEAD_BYTES = 5;
const INPUT = 1;
const RESIZE = 2;
const RESIZE_BYTES = 16;

// A frame is a kind byte, a big-endian uint32 length and that many bytes. Input is passed on as it comes, so one frame
// may arrive as several. A kind nobody knows is skipped.
export function frameReader(onFrame: (frame: Frame) => void): (chunk: Uint8Array) => void {
  const head = Buffer.alloc(HEAD_BYTES);
  const resize = Buffer.alloc(RESIZE_BYTES);
  let headFilled = 0;
  let length = 0;
  let left = 0;
  return (chunk) => {
    let at = 0;
    while (at < chunk.length) {
      if (headFilled < HEAD_BYTES) {
        const part = chunk.subarray(at, at + HEAD_BYTES - headFilled);
        head.set(part, headFilled);
        headFilled += part.length;
        at += part.length;
        if (headFilled < HEAD_BYTES) return;
        length = left = head.readUInt32BE(1);
      }
      const part = chunk.subarray(at, at + left);
      at += part.length;
      const resizes = head[0] === RESIZE && length === RESIZE_BYTES;
      if (head[0] === INPUT && part.length > 0) onFrame({ kind: "input", bytes: part });
      if (resizes) resize.set(part, length - left);
      left -= part.length;
      if (left > 0) return;
      headFilled = 0;
      if (resizes) onFrame({ kind: "resize", size: sizeIn(resize) });
    }
  };
}

function sizeIn(payload: Buffer): TerminalSize {
  return {
    columns: payload.readUInt32BE(0),
    rows: payload.readUInt32BE(4),
    cellWidth: payload.readUInt32BE(8),
    cellHeight: payload.readUInt32BE(12),
  };
}
