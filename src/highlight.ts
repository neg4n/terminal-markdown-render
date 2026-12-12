import fs from "node:fs";
import path from "node:path";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import type { Highlight, Span } from "./code-colours";
import { createTextSet } from "./lru";
import { queueCalls, retryOnce, splitByLength, TimedOut, timeLimit, TOO_SLOW_BUDGET } from "./queue";

interface Lexer {
  window: BrowserWindow;
  ready: Promise<Electron.WebContents>;
}

export interface Highlighter extends Highlight {
  start(): void;
}

const MAX_CODE_LENGTH = 100_000;
const MAX_CALL_LENGTH = MAX_CODE_LENGTH;
// A fresh lexer sets up its GPU pipeline on its first lex, which on a software adapter takes about 8 seconds.
const START_UP_MS = 15_000;
const CALL_MS = 10_000;

class StartUpTimedOut extends Error {
  override name = "StartUpTimedOut";
}

export function createHighlighter(): Highlighter {
  let lexer: Lexer | null = null;
  let failed = false;
  const tooSlow = createTextSet(TOO_SLOW_BUDGET);
  const discard = (): void => {
    if (lexer && !lexer.window.isDestroyed()) lexer.window.destroy();
    lexer = null;
  };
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
  const call = queueCalls<readonly string[], readonly (readonly Span[])[] | null>({
    run: (codes) =>
      failed
        ? Promise.resolve(null)
        : retryOnce(() => lexOnce(codes), discard, (error) => !(error instanceof StartUpTimedOut)),
    lengthOf: totalLength,
    maxLength: MAX_CALL_LENGTH,
    fallback: [],
  });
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
    lexer.ready.catch(() => {});
  };
  const highlight: Highlight = async (codes, signal) => {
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
