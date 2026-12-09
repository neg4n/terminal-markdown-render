import fs from "node:fs";
import path from "node:path";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import type { Highlight, Span } from "./render";

export function createHighlighter(): Highlight {
  let lexer: Promise<Electron.WebContents> | null = null;
  let failed = false;
  return async (code) => {
    if (failed) return [];
    try {
      lexer ??= loadLexer();
      const spans: unknown = await (await lexer).executeJavaScript(`lex(${JSON.stringify(code)})`);
      return toSpans(spans);
    } catch (error) {
      // Electron's process.stderr does not reach pixel's log file; a direct write to fd 2 does.
      if (!failed) fs.writeSync(2, `terminal-markdown-render: code highlighting is off: ${String(error)}\n`);
      failed = true;
      return [];
    }
  };
}

async function loadLexer(): Promise<Electron.WebContents> {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "highlighter" } });
  try {
    // gpu-lexer needs WebGPU, which only exists in a secure context; a file:// page is one, data: and about:blank are not.
    await window.loadFile(blankPage());
    const bundle = await fs.promises.readFile(require.resolve("gpu-lexer"), "base64");
    await window.webContents.executeJavaScript(
      `import("data:text/javascript;base64,${bundle}").then((lexer) => { globalThis.lex = lexer.parse; })`,
    );
    return window.webContents;
  } catch (error) {
    window.destroy();
    throw error;
  }
}

function blankPage(): string {
  const file = path.join(app.getPath("userData"), "highlighter.html");
  fs.writeFileSync(file, "<!doctype html><title>highlighter</title>");
  return file;
}

function toSpans(value: unknown): Span[] {
  if (!Array.isArray(value)) throw new Error("gpu-lexer did not return a span list");
  return value.map(toSpan);
}

function toSpan(value: unknown): Span {
  if (typeof value === "object" && value !== null && "type" in value && "start" in value && "end" in value) {
    const { type, start, end } = value;
    if (typeof type === "string" && /^[a-z]+$/.test(type) && typeof start === "number" && typeof end === "number") {
      return { type, start, end };
    }
  }
  throw new Error(`gpu-lexer returned an unexpected span: ${JSON.stringify(value)}`);
}
