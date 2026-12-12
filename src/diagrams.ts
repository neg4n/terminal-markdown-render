import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import type { Diagram } from "./drawings";
import { createTextSet } from "./lru";
import { queueCalls, retryOnce, TimedOut, timeLimit, TOO_SLOW_BUDGET } from "./queue";
import type { ColorScheme } from "./scheme";

interface Drawer {
  window: BrowserWindow;
  ready: Promise<Electron.WebContents>;
}

export interface Diagrams extends Diagram {
  start(): void;
}

interface DiagramCall {
  code: string;
  scheme: ColorScheme;
}

const START_UP_MS = 15_000;
const DRAW_MS = 10_000;

class StartUpTimedOut extends Error {
  override name = "StartUpTimedOut";
}

export function createDiagrams(): Diagrams {
  let drawer: Drawer | null = null;
  let failed = false;
  let drawn = 0;
  const tooSlow = createTextSet(TOO_SLOW_BUDGET);
  const discard = (): void => {
    if (drawer && !drawer.window.isDestroyed()) drawer.window.destroy();
    drawer = null;
  };
  const log = (line: string): void => {
    fs.writeSync(2, `terminal-markdown-render: ${line}\n`);
  };
  const drawOnce = async ({ code, scheme }: DiagramCall): Promise<string | null> => {
    const { ready } = (drawer ??= openDrawer());
    const page = await timeLimit(() => ready, START_UP_MS, discard, "starting the diagram window").catch(
      (error: unknown) => {
        throw error instanceof TimedOut ? new StartUpTimedOut(error.message) : error;
      },
    );
    drawn += 1;
    const script = renderScript(code, scheme, `tmr-diagram-${drawn}`);
    const svg: unknown = await timeLimit(() => page.executeJavaScript(script), DRAW_MS, discard, "drawing a diagram");
    return typeof svg === "string" ? svg : null;
  };
  const retries = (error: unknown): boolean => !(error instanceof TimedOut || error instanceof StartUpTimedOut);
  const draw = queueCalls<DiagramCall, string | null>({
    run: (call) =>
      failed || tooSlow.has(call.code) ? Promise.resolve(null) : retryOnce(() => drawOnce(call), discard, retries),
    lengthOf: ({ code }) => code.length,
    maxLength: 50_000,
    fallback: null,
  });
  const start = (): void => {
    if (failed || drawer) return;
    drawer = openDrawer();
    drawer.ready.catch(() => {});
  };
  const diagram: Diagram = async (code, scheme) => {
    try {
      return await draw({ code, scheme });
    } catch (error) {
      if (error instanceof TimedOut) {
        log(`a Mermaid diagram timed out: ${error.message}`);
        tooSlow.add(code);
        return null;
      }
      if (!failed) log(`Mermaid diagrams are off: ${error instanceof StartUpTimedOut ? error.message : String(error)}`);
      failed = true;
      discard();
      return null;
    }
  };
  return Object.assign(diagram, { start });
}

// Mermaid leaves elements in the page when it fails, so the page is emptied after every call. Mermaid's SVG is HTML
// markup; the page shows it as an image, which is read as XML, so it is parsed as HTML and written out again as XML.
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
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith("file:") });
  });
  return { window, ready: loadDrawer(window) };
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
