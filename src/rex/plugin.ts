import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

import { readLines } from "../json-lines";
import { openBlock } from "./block";
import type { Block } from "./block";
import type { StartPreview } from "./preview-process";
import { connectTerminal } from "./terminal-link";
import { chooseRevision, encode, isFilePath, parse, TOO_OLD } from "./wire";
import type { Answer, BlockId, FilePath, FromRex, Place, Request, ToRex } from "./wire";

// The plugin process: one for all blocks, for as long as Rex keeps it.

export interface PluginMeans {
  readonly input: Readable;
  readonly output: Writable;
  readonly start: StartPreview;
  readonly version: string;
  log(line: string): void;
  exit(code: number): void;
}

type Phase =
  | { readonly kind: "waiting for hello" }
  | { readonly kind: "serving"; readonly endpoint: string }
  | { readonly kind: "leaving" };

const MAX_LINE_BYTES = 8 * 1024 * 1024;
// Of the time Rex gives, what is left for removing files and saying goodbye.
const LAST_WORDS_MS = 300;
const GRACE_WITHOUT_REX_MS = 1000;
const STATE_FILE = "state.json";
const DONE: Answer = { kind: "done" };

export function servePlugin({ input, output, start, version, log, exit }: PluginMeans): void {
  let phase: Phase = { kind: "waiting for hello" };
  const blocks = new Map<BlockId, Block>();
  // Closed ones whose app is still going.
  const closing = new Set<Block>();

  readLines(input, MAX_LINE_BYTES, (line) => receive(parse(line)));
  input.on("error", (error) => log(`reading from Rex failed: ${error.message}`));
  input.once("close", () => void leaveWithin(GRACE_WITHOUT_REX_MS, 1));
  output.on("error", (error) => {
    log(`writing to Rex failed: ${error.message}`);
    void leaveWithin(GRACE_WITHOUT_REX_MS, 1);
  });

  function send(message: ToRex): void {
    if (output.writable) output.write(`${encode(message)}\n`);
  }

  function receive(message: FromRex): void {
    switch (message.kind) {
      case "hello":
        return greet(message.revision, message.endpoint);
      case "request":
        return send({ kind: "answer", id: message.id, answer: answerTo(message.body) });
      case "cancel":
        return blocks.get(message.block)?.canceled(message.stream);
      case "event":
        return send({ kind: "ack", block: message.block, seq: message.seq });
      case "shutdown":
        return void leaveWithin(message.graceMs, 0);
      case "unreadable":
        return log(`skipped a message from Rex, ${message.why}`);
      case "ignored":
        return;
    }
  }

  function greet(offered: number, endpoint: string): void {
    if (phase.kind !== "waiting for hello") return;
    const revision = chooseRevision(offered);
    if (revision === null) return goodbye(TOO_OLD, 1);
    if (revision < offered) log(`Rex speaks plugin revision ${offered}, this version was tried with ${revision}`);
    phase = { kind: "serving", endpoint };
    send({ kind: "welcome", revision, version });
  }

  function answerTo(request: Request): Answer {
    try {
      return answer(request);
    } catch (error) {
      log(`${request.kind} failed: ${error instanceof Error ? error.stack : String(error)}`);
      return { kind: "refused", code: "internal", message: error instanceof Error ? error.message : String(error) };
    }
  }

  function answer(request: Request): Answer {
    if (request.kind === "ping") return DONE;
    if (request.kind === "unusable") return { kind: "refused", code: request.code, message: request.why };
    if (phase.kind !== "serving") return { kind: "refused", code: "conflict", message: "the plugin is not serving" };
    const { endpoint } = phase;
    switch (request.kind) {
      case "create":
        add(request.block, firstLine(request.file), endpoint);
        return DONE;
      case "restore":
        add(request.block, savedPlace(request.dir) ?? firstLine(request.file), endpoint);
        return DONE;
    }
    const id = request.kind === "terminal" ? request.terminal.block : request.block;
    const block = blocks.get(id);
    if (block === undefined) return { kind: "refused", code: "not_found", message: `no block ${id}` };
    switch (request.kind) {
      case "terminal":
        block.terminalOpened(request.terminal);
        return DONE;
      case "call":
        return block.call(request.call);
      case "snapshot":
        fs.writeFileSync(path.join(request.dir, STATE_FILE), JSON.stringify(block.place() ?? {}));
        return DONE;
      case "close":
        blocks.delete(id);
        closing.add(block);
        void block.stop("close").then(() => closing.delete(block));
        return DONE;
    }
  }

  function add(id: BlockId, place: Place | null, endpoint: string): void {
    const block = openBlock(id, place, {
      connect: (request, events) => connectTerminal(request, { endpoint, send, ...events }),
      start,
      sameFile: (a, b) => realFile(a) === realFile(b),
      send,
    });
    blocks.set(id, block);
  }

  async function leaveWithin(graceMs: number, code: number): Promise<void> {
    if (phase.kind === "leaving") return;
    phase = { kind: "leaving" };
    const killAfterMs = Math.max(0, graceMs - LAST_WORDS_MS);
    let giveUp: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all([...blocks.values(), ...closing].map((block) => block.stop("keep", killAfterMs))),
      new Promise((resolve) => (giveUp = setTimeout(resolve, killAfterMs + LAST_WORDS_MS / 2))),
    ]);
    clearTimeout(giveUp);
    goodbye("shutdown", code);
  }

  function goodbye(reason: string, code: number): void {
    phase = { kind: "leaving" };
    if (!output.writable) return exit(code);
    output.write(`${encode({ kind: "bye", reason })}\n`, () => exit(code));
  }
}

function firstLine(file: FilePath | null): Place | null {
  return file === null ? null : { file, line: 1 };
}

function realFile(file: FilePath): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

// What a snapshot wrote. Rex loses the block for good when a restore fails, so anything else counts as no snapshot.
function savedPlace(directory: string | null): Place | null {
  if (directory === null) return null;
  let saved: unknown;
  try {
    saved = JSON.parse(fs.readFileSync(path.join(directory, STATE_FILE), "utf8"));
  } catch {
    return null;
  }
  if (typeof saved !== "object" || saved === null || !("file" in saved) || !isFilePath(saved.file)) return null;
  const line = "line" in saved ? saved.line : null;
  return { file: saved.file, line: typeof line === "number" && Number.isInteger(line) && line >= 1 ? line : 1 };
}
