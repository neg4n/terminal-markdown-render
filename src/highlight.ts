import fs from "node:fs";
import path from "node:path";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import { createTextSet } from "./lru";
import { queueCalls, retryOnce, splitByLength, TimedOut, timeLimit, TOO_SLOW_BUDGET } from "./queue";
import type { Highlight, Span } from "./render";

interface Lexer {
  window: BrowserWindow;
  ready: Promise<Electron.WebContents>;
}

export interface Highlighter extends Highlight {
  // Starts the lexer's window and its first lex ahead of the first call, which then waits for that start.
  start(): void;
}

// A code over this length is not sent and gets no spans.
const MAX_CODE_LENGTH = 100_000;
// The codes of a document go to the hidden page in calls of at most this many characters, so a call has no more to
// lex within the timeout than a single code of the longest length sent.
const MAX_CALL_LENGTH = MAX_CODE_LENGTH;
// A fresh lexer sets up its GPU pipeline on its first lex, which on a software adapter takes about 8 seconds.
const START_UP_MS = 15_000;
const CALL_MS = 10_000;

class StartUpTimedOut extends Error {
  override name = "StartUpTimedOut";
}

// A lexer that fails or takes too long to lex is replaced and the call tried once more. A call that still fails,
// or a lexer that takes too long to start, turns highlighting off until the app restarts. A call that still takes
// too long gives its codes, and those of the calls after it in the same render, no spans, and its codes are not
// sent again.
export function createHighlighter(): Highlighter {
  let lexer: Lexer | null = null;
  let failed = false;
  const tooSlow = createTextSet(TOO_SLOW_BUDGET);
  // A lexer that failed or stopped answering is thrown away; the next call loads a fresh one.
  const discard = (): void => {
    if (lexer && !lexer.window.isDestroyed()) lexer.window.destroy();
    lexer = null;
  };
  // Electron's process.stderr does not reach pixel's log file; a direct write to fd 2 does.
  const log = (line: string): void => {
    fs.writeSync(2, `terminal-markdown-render: ${line}\n`);
  };
  const turnOff = (reason: string): void => {
    if (!failed) log(`code highlighting is off: ${reason}`);
    failed = true;
    discard();
  };
  const lexOnce = async (codes: readonly string[]): Promise<Span[][]> => {
    const { ready } = (lexer ??= openLexer());
    const page = await timeLimit(() => ready, START_UP_MS, discard, "starting the lexer").catch((error: unknown) => {
      throw error instanceof TimedOut ? new StartUpTimedOut(error.message) : error;
    });
    const lists: unknown = await timeLimit(() => page.executeJavaScript(lexScript(codes)), CALL_MS, discard, "lexing");
    return toSpanLists(lists, codes);
  };
  // The retry runs inside the queued call, so it never runs alongside the next call.
  const call = queueCalls<readonly string[], readonly (readonly Span[])[] | null>({
    run: (codes) =>
      failed
        ? Promise.resolve(null)
        : retryOnce(() => lexOnce(codes), discard, (error) => !(error instanceof StartUpTimedOut)),
    lengthOf: totalLength,
    maxLength: MAX_CALL_LENGTH,
    fallback: [],
  });
  // The span lists of a call, null once highlighting is off, or "timed out".
  const lexCall = async (codes: readonly string[]): Promise<readonly (readonly Span[])[] | null | "timed out"> => {
    try {
      return await call(codes);
    } catch (error) {
      if (error instanceof StartUpTimedOut) {
        turnOff(error.message);
      } else if (error instanceof TimedOut) {
        log(`code highlighting timed out: ${error.message}`);
        return "timed out";
      } else {
        turnOff(String(error));
      }
      return null;
    }
  };
  const start = (): void => {
    if (failed || lexer) return;
    lexer = openLexer();
    // A start that fails is seen, and handled, by the call that waits for it.
    lexer.ready.catch(() => {});
  };
  // Once the signal is aborted no further call starts, and the codes of the calls not made get no spans.
  const highlight: Highlight = async (codes, signal) => {
    // Each code is sent once, so a call that fails cannot replace the spans an earlier call gave a repeated code.
    const sent = [...new Set(codes)].filter((code) => code.length <= MAX_CODE_LENGTH && !tooSlow.has(code));
    const spans = new Map<string, readonly Span[]>();
    for (const batch of splitByLength(sent, (code) => code.length, MAX_CALL_LENGTH)) {
      if (signal?.aborted || failed) break;
      const lists = await lexCall(batch);
      if (lists === "timed out") {
        for (const code of batch) tooSlow.add(code);
        break;
      }
      if (lists === null) break;
      batch.forEach((code, index) => spans.set(code, lists[index] ?? []));
    }
    return codes.map((code) => spans.get(code) ?? []);
  };
  return Object.assign(highlight, { start });
}

// Lexes each code in turn inside the hidden page and returns their span lists in order.
function lexScript(codes: readonly string[]): string {
  return `(async () => {
  const lists = [];
  for (const code of ${JSON.stringify(codes)}) lists.push(await lex(code));
  return lists;
})()`;
}

function totalLength(codes: readonly string[]): number {
  return codes.reduce((total, code) => total + code.length, 0);
}

function openLexer(): Lexer {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "highlighter" } });
  return { window, ready: loadLexer(window) };
}

async function loadLexer(window: BrowserWindow): Promise<Electron.WebContents> {
  try {
    // gpu-lexer needs WebGPU, which only exists in a secure context; a file:// page is one, data: and about:blank are not.
    await window.loadFile(blankPage());
    const bundle = await fs.promises.readFile(require.resolve("gpu-lexer"), "base64");
    // gpu-lexer has no ready signal, so a one-character lex sets up its pipeline before the first call.
    await window.webContents.executeJavaScript(
      `import("data:text/javascript;base64,${bundle}").then(async (lexer) => {
  globalThis.lex = lexer.parse;
  await lexer.parse("x");
})`,
    );
    return window.webContents;
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}

function blankPage(): string {
  const file = path.join(app.getPath("userData"), "highlighter.html");
  fs.writeFileSync(file, "<!doctype html><title>highlighter</title>");
  return file;
}

function toSpanLists(value: unknown, codes: readonly string[]): Span[][] {
  if (!Array.isArray(value) || value.length !== codes.length) {
    throw new Error("gpu-lexer did not return a span list per code");
  }
  return codes.map((code, index) => toSpans(value[index], code));
}

function toSpans(value: unknown, code: string): Span[] {
  if (!Array.isArray(value)) throw new Error("gpu-lexer did not return a span list");
  return value.map((span) => toSpan(span, code));
}

function toSpan(value: unknown, code: string): Span {
  if (typeof value === "object" && value !== null && "type" in value && "start" in value && "end" in value) {
    const { type, start, end } = value;
    const known = typeof type === "string" && /^[a-z]+$/.test(type);
    if (known && typeof start === "number" && typeof end === "number" && isOffsetRange(start, end, code.length)) {
      return { type, start, end };
    }
  }
  throw new Error(`gpu-lexer returned an unexpected span: ${JSON.stringify(value)}`);
}

function isOffsetRange(start: number, end: number, length: number): boolean {
  return Number.isInteger(start) && Number.isInteger(end) && 0 <= start && start <= end && end <= length;
}
