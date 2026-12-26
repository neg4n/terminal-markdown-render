import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import type { OpenedWindow, WindowPort } from "./hidden-window";

// The hidden windows of the Electron app: the lexer's and the diagrams'.

export const LEXER_WINDOW: WindowPort = { open: () => opened(openLexer(), loadLexer) };

export const DIAGRAM_WINDOW: WindowPort = { open: () => opened(openDrawer(), loadDrawer) };

function opened(window: BrowserWindow, load: (window: BrowserWindow) => Promise<Electron.WebContents>): OpenedWindow {
  return {
    ready: load(window).then((contents) => ({ run: (script: string) => contents.executeJavaScript(script) })),
    close() {
      if (!window.isDestroyed()) window.destroy();
    },
  };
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

function openDrawer(): BrowserWindow {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "diagrams" } });
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith("file:") });
  });
  return window;
}

async function loadDrawer(window: BrowserWindow): Promise<Electron.WebContents> {
  try {
    await window.loadFile(drawerPage());
    const ready: unknown = await window.webContents.executeJavaScript(`typeof mermaid === "object"`);
    if (ready !== true) throw new Error("the Mermaid bundle did not load");
    return window.webContents;
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}

const DRAWER_CSP = "default-src 'none'; script-src file:; style-src 'unsafe-inline'";

function drawerPage(): string {
  const bundle = path.join(__dirname, "vendor", "mermaid", "mermaid.min.js");
  const file = path.join(app.getPath("userData"), "diagrams.html");
  fs.writeFileSync(
    file,
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${DRAWER_CSP}">` +
      `<title>diagrams</title><body></body><script src="${pathToFileURL(bundle).href}"></script>`,
  );
  return file;
}
