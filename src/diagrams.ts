import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { app, BrowserWindow } from "@zenbu-labs/pixel/electron";

import type { Diagram } from "./drawings";
import { hiddenWindow } from "./hidden-window";
import { createTextSet } from "./lru";
import { TOO_SLOW_BUDGET } from "./queue";
import type { ColorScheme } from "./scheme";

export interface Diagrams extends Diagram {
  start(): void;
}

interface DiagramCall {
  code: string;
  scheme: ColorScheme;
}

const MAX_DIAGRAM_LENGTH = 50_000;
const DRAW_MS = 10_000;

export function createDiagrams(): Diagrams {
  const tooSlow = createTextSet(TOO_SLOW_BUDGET);
  let drawn = 0;
  const drawer = hiddenWindow<DiagramCall, string | null, string | null>({
    says: { off: "Mermaid diagrams are off", timedOut: "a Mermaid diagram timed out" },
    doing: { startingUp: "starting the diagram window", calling: "drawing a diagram" },
    open: openDrawer,
    load: loadDrawer,
    callMs: DRAW_MS,
    script: ({ code, scheme }) => {
      drawn += 1;
      return renderScript(code, scheme, `tmr-diagram-${drawn}`);
    },
    read: (svg) => (typeof svg === "string" ? svg : null),
    retriesTimedOutCall: false,
    lengthOf: ({ code }) => code.length,
    maxLength: MAX_DIAGRAM_LENGTH,
    skips: ({ code }) => tooSlow.has(code),
    answer: (outcome, { code }) => {
      if (outcome.kind === "timed out") tooSlow.add(code);
      return outcome.kind === "answered" ? outcome.output : null;
    },
  });
  const diagram: Diagram = (code, scheme) => drawer.call({ code, scheme });
  return Object.assign(diagram, { start: drawer.start });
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
