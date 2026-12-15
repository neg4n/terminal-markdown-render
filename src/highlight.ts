import fs from "node:fs";
import path from "node:path";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import type { Highlight, Span } from "./code-colours";
import { hiddenWindow } from "./hidden-window";
import { createTextSet } from "./lru";
import { splitByLength, TOO_SLOW_BUDGET } from "./queue";

export interface Highlighter extends Highlight {
  start(): void;
}

const MAX_CODE_LENGTH = 100_000;
const MAX_CALL_LENGTH = MAX_CODE_LENGTH;
// A fresh lexer sets up its GPU pipeline on its first lex, which on a software adapter takes about 8 seconds.
const START_UP_MS = 15_000;
const LEX_MS = 10_000;

export function createHighlighter(): Highlighter {
  const tooSlow = createTextSet(TOO_SLOW_BUDGET);
  const lexer = hiddenWindow<readonly string[], Span[][]>({
    says: { off: "code highlighting is off", timedOut: "code highlighting timed out" },
    doing: { startingUp: "starting the lexer", calling: "lexing" },
    open: openLexer,
    load: loadLexer,
    startUpMs: START_UP_MS,
    callMs: LEX_MS,
    script: lexScript,
    read: toSpanLists,
    retriesTimedOutCall: true,
    lengthOf: totalLength,
    maxLength: MAX_CALL_LENGTH,
    timedOut: (codes) => {
      for (const code of codes) tooSlow.add(code);
    },
  });
  const highlight: Highlight = async (codes, signal) => {
    const sent = [...new Set(codes)].filter((code) => code.length <= MAX_CODE_LENGTH && !tooSlow.has(code));
    const spans = new Map<string, readonly Span[]>();
    for (const batch of splitByLength(sent, (code) => code.length, MAX_CALL_LENGTH)) {
      if (signal?.aborted || lexer.off) break;
      const lists = await lexer.call(batch);
      if (lists === null) break;
      batch.forEach((code, index) => spans.set(code, lists[index] ?? []));
    }
    return codes.map((code) => spans.get(code) ?? null);
  };
  return Object.assign(highlight, { start: lexer.start });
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

function openLexer(): BrowserWindow {
  return new BrowserWindow({ show: false, webPreferences: { partition: "highlighter" } });
}

async function loadLexer(window: BrowserWindow): Promise<Electron.WebContents> {
  try {
    // gpu-lexer needs WebGPU, which only exists in a secure context; a file:// page is one, data: and about:blank are not.
    await window.loadFile(blankPage());
    const bundle = await lexerBundle();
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

let bundleRead: Promise<string> | undefined;

// A replacement window reuses the bundle the first one read; a failed read is tried again next time.
function lexerBundle(): Promise<string> {
  bundleRead ??= fs.promises.readFile(require.resolve("gpu-lexer"), "base64").catch((error: unknown) => {
    bundleRead = undefined;
    throw error;
  });
  return bundleRead;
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
