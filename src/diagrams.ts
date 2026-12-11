import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import { queueCalls, retryOnce, TimedOut, timeLimit } from "./queue";
import type { Diagram } from "./render";
import type { ColorScheme } from "./scheme";

interface Drawer {
  window: BrowserWindow;
  ready: Promise<Electron.WebContents>;
}

interface DiagramCall {
  code: string;
  scheme: ColorScheme;
}

// Mermaid needs a DOM, so diagrams are drawn in a hidden window, one at a time. A diagram that cannot be drawn,
// is over 50,000 characters or takes over 10 seconds gives null, and the block shows as code. A window that fails
// is replaced and the diagram tried once more; a second failure turns diagrams off until the app restarts.
export function createDiagrams(): Diagram {
  let drawer: Drawer | null = null;
  let failed = false;
  let drawn = 0;
  // A window that failed or stopped answering is thrown away; the next call loads a fresh one.
  const discard = (): void => {
    if (drawer && !drawer.window.isDestroyed()) drawer.window.destroy();
    drawer = null;
  };
  const drawOnce = async ({ code, scheme }: DiagramCall): Promise<string | null> => {
    drawer ??= openDrawer();
    drawn += 1;
    const page = await drawer.ready;
    const svg: unknown = await page.executeJavaScript(renderScript(code, scheme, `tmr-diagram-${drawn}`));
    return typeof svg === "string" ? svg : null;
  };
  // A drawing that takes too long is not tried again: the next diagram gets the fresh window.
  const attempt = (call: DiagramCall): Promise<string | null> =>
    timeLimit(() => drawOnce(call), 10_000, discard, "drawing a diagram");
  const draw = queueCalls<DiagramCall, string | null>({
    run: (call) =>
      failed ? Promise.resolve(null) : retryOnce(() => attempt(call), discard, (error) => !(error instanceof TimedOut)),
    lengthOf: ({ code }) => code.length,
    maxLength: 50_000,
    fallback: null,
  });
  return async (code, scheme) => {
    try {
      return await draw({ code, scheme });
    } catch (error) {
      if (error instanceof TimedOut) return null;
      // Electron's process.stderr does not reach pixel's log file; a direct write to fd 2 does.
      if (!failed) fs.writeSync(2, `terminal-markdown-render: Mermaid diagrams are off: ${String(error)}\n`);
      failed = true;
      discard();
      return null;
    }
  };
}

// Renders one diagram and returns its SVG, or null for a syntax error. The id is unique within every page, as the
// SVG's own styles select it by id. Mermaid leaves elements in the page when it fails, so the page is emptied after
// every call. Mermaid's SVG is HTML markup, with labels that can hold `<img>` or `&nbsp;`; the page shows it as an
// image, which is read as XML, so it is parsed as HTML and written out again as XML.
function renderScript(code: string, scheme: ColorScheme, id: string): string {
  const theme = scheme === "dark" ? "dark" : "default";
  return `(async () => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: ${JSON.stringify(theme)} });
  try {
    const { svg } = await mermaid.render(${JSON.stringify(id)}, ${JSON.stringify(code)});
    const root = new DOMParser().parseFromString(svg, "text/html").body.firstElementChild;
    return root ? new XMLSerializer().serializeToString(root) : null;
  } catch {
    return null;
  } finally {
    document.body.replaceChildren();
  }
})()`;
}

function openDrawer(): Drawer {
  const window = new BrowserWindow({ show: false, webPreferences: { partition: "diagrams" } });
  // The window loads its page and the bundle. Anything a diagram asks for elsewhere is cancelled.
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith("file:") });
  });
  return { window, ready: loadDrawer(window) };
}

// mermaid.min.js is Mermaid's self-contained browser bundle: it defines the global `mermaid` and loads nothing else.
// The build copies it to dist/vendor/mermaid (scripts/vendor-mermaid.mjs), so the installed package needs no mermaid dependency.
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

// Mermaid needs the bundle and inline styles; the policy allows nothing else, so no diagram reaches the network.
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
