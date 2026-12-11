import fs from "node:fs";
import path from "node:path";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import { queueCalls, retryOnce, splitByLength } from "./queue";
import type { Highlight, Span } from "./render";

interface Lexer {
  window: BrowserWindow;
  ready: Promise<Electron.WebContents>;
}

// A code over this length is not sent and gets no spans.
const MAX_CODE_LENGTH = 100_000;
// The codes of a document go to the hidden page in calls of at most this many characters, so a call has no more to
// lex within the timeout than a single code of the longest length sent.
const MAX_CALL_LENGTH = MAX_CODE_LENGTH;

// A lexer that fails is replaced and the call tried once more; a second failure turns highlighting off until the
// app restarts. A call that fails or takes too long gives each of its codes no spans.
export function createHighlighter(): Highlight {
  let lexer: Lexer | null = null;
  let failed = false;
  // A lexer that failed or stopped answering is thrown away; the next call loads a fresh one.
  const discard = (): void => {
    if (lexer && !lexer.window.isDestroyed()) lexer.window.destroy();
    lexer = null;
  };
  const lexOnce = async (codes: readonly string[]): Promise<Span[][]> => {
    lexer ??= openLexer();
    const lists: unknown = await (await lexer.ready).executeJavaScript(lexScript(codes));
    return toSpanLists(lists, codes);
  };
  const call = queueCalls<readonly string[], readonly (readonly Span[])[]>({
    run: (codes) => (failed ? Promise.resolve([]) : retryOnce(() => lexOnce(codes), discard)),
    onTimeout: discard,
    lengthOf: totalLength,
    // A call that takes too long gives no span lists, so its code renders as plain code.
    fallback: [],
    limits: { maxLength: MAX_CALL_LENGTH, timeoutMs: 10_000 },
  });
  const lexCall = async (codes: readonly string[]): Promise<readonly (readonly Span[])[]> => {
    try {
      return await call(codes);
    } catch (error) {
      // Electron's process.stderr does not reach pixel's log file; a direct write to fd 2 does.
      if (!failed) fs.writeSync(2, `terminal-markdown-render: code highlighting is off: ${String(error)}\n`);
      failed = true;
      discard();
      return [];
    }
  };
  // Once the signal is aborted no further call starts, and the codes of the calls not made get no spans.
  return async (codes, signal) => {
    // Each code is sent once, so a call that fails cannot replace the spans an earlier call gave a repeated code.
    const sent = [...new Set(codes)].filter((code) => code.length <= MAX_CODE_LENGTH);
    const spans = new Map<string, readonly Span[]>();
    for (const batch of splitByLength(sent, (code) => code.length, MAX_CALL_LENGTH)) {
      if (signal?.aborted) break;
      const lists = await lexCall(batch);
      batch.forEach((code, index) => spans.set(code, lists[index] ?? []));
    }
    return codes.map((code) => spans.get(code) ?? []);
  };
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
    await window.webContents.executeJavaScript(
      `import("data:text/javascript;base64,${bundle}").then((lexer) => { globalThis.lex = lexer.parse; })`,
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
