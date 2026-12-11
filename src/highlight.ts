import fs from "node:fs";
import path from "node:path";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import { queueCalls, retryOnce } from "./queue";
import type { Highlight, Span } from "./render";

interface Lexer {
  window: BrowserWindow;
  ready: Promise<Electron.WebContents>;
}

// A lexer that fails is replaced and the code tried once more; a second failure turns highlighting off until the
// app restarts.
export function createHighlighter(): Highlight {
  let lexer: Lexer | null = null;
  let failed = false;
  // A lexer that failed or stopped answering is thrown away; the next call loads a fresh one.
  const discard = (): void => {
    if (lexer && !lexer.window.isDestroyed()) lexer.window.destroy();
    lexer = null;
  };
  const lexOnce = async (code: string): Promise<readonly Span[]> => {
    lexer ??= openLexer();
    const spans: unknown = await (await lexer.ready).executeJavaScript(`lex(${JSON.stringify(code)})`);
    return toSpans(spans, code);
  };
  const highlight = queueCalls<string, readonly Span[]>({
    run: (code) => (failed ? Promise.resolve([]) : retryOnce(() => lexOnce(code), discard)),
    onTimeout: discard,
    lengthOf: (code) => code.length,
    // Code over the limit, or code that takes too long, renders as plain code.
    fallback: [],
    limits: { maxLength: 100_000, timeoutMs: 10_000 },
  });
  return async (code) => {
    try {
      return await highlight(code);
    } catch (error) {
      // Electron's process.stderr does not reach pixel's log file; a direct write to fd 2 does.
      if (!failed) fs.writeSync(2, `terminal-markdown-render: code highlighting is off: ${String(error)}\n`);
      failed = true;
      discard();
      return [];
    }
  };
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
