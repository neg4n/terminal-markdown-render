import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, TerminalColors, WebViewHandle, WebViewState } from "@zenbu-labs/pixel";
import { net, protocol, shell } from "@zenbu-labs/pixel/electron";

import { flru } from "./flru";
import { createHighlighter } from "./highlight";
import { createRenderer } from "./render";
import type { PageColors } from "./render";

const SCHEME = "md";
const POLL_MS = 100;
const CLICK_MS = 1000;
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);

const CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  `img-src ${SCHEME}: https: http: data:`,
  `media-src ${SCHEME}: https: http: data:`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const file = process.argv[2];
if (!file) throw new Error("usage: pixel dist/app.js -- <file.md>");

const render = createRenderer(createHighlighter());
const documents = flru<string>(16);
let page: WebViewHandle | null = null;
let watched: string | null = null;
let lastInput = 0;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    const { ctrl, alt, super: cmd } = event.mods;
    if ((ctrl && event.key === "c") || (!ctrl && !alt && !cmd && event.key === "q")) {
      root.stop();
      return true;
    }
  },
  onColors() {
    page?.reload();
  },
});

protocol.handle(SCHEME, (request) => serve(decodeURIComponent(new URL(request.url).pathname)));

page = root.loadURL(documentUrl(path.resolve(file)), {
  onOpenWindow: ({ url }) => (keepInPane(url) ? "navigate" : "deny"),
});
page.webContents.on("will-navigate", (event) => {
  if (!keepInPane(event.url)) event.preventDefault();
});
page.webContents.on("input-event", (_event, input) => {
  if (input.type === "mouseUp" || input.type === "keyDown") lastInput = Date.now();
});
page.onChange(follow);

// Whether the pane may show url. A link the user just clicked goes to the browser or the file manager instead;
// a page that navigates on its own, such as a meta refresh, opens nothing.
function keepInPane(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const target = new URL(url);
  const local = target.protocol === `${SCHEME}:` ? decodeURIComponent(target.pathname) : null;
  if (local && isMarkdown(local)) return true;
  if (Date.now() - lastInput > CLICK_MS) return false;
  if (local) shell.showItemInFolder(local);
  else if (EXTERNAL_SCHEMES.has(target.protocol)) void shell.openExternal(target.href);
  return false;
}

function follow(state: WebViewState): void {
  const shown = localMarkdown(state.url);
  if (!shown || shown === watched) return;
  if (watched) fs.unwatchFile(watched, onFileChange);
  watched = shown;
  fs.watchFile(shown, { interval: POLL_MS }, onFileChange);
  root.setTitle(path.basename(shown));
}

function onFileChange(current: fs.Stats, previous: fs.Stats): void {
  if (current.mtimeMs !== previous.mtimeMs) page?.reload();
}

async function serve(target: string): Promise<Response> {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) {
    return new Response(`Not found: ${target}`, {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (!isMarkdown(target)) return net.fetch(pathToFileURL(target).toString());
  const colors = pageColors(root.info.colors);
  const key = [target, stat.mtimeMs, stat.size, ...Object.values(colors)].join("\n");
  let html = documents.get(key);
  if (html === undefined) {
    html = await render(await fs.promises.readFile(target, "utf8"), path.basename(target), colors);
    documents.set(key, html);
  }
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP },
  });
}

function documentUrl(absolute: string): string {
  return `${SCHEME}://local${pathToFileURL(absolute).pathname}`;
}

function localMarkdown(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== `${SCHEME}:`) return null;
  const target = decodeURIComponent(parsed.pathname);
  return isMarkdown(target) ? target : null;
}

function isMarkdown(target: string): boolean {
  return /\.(md|markdown)$/i.test(target);
}

function pageColors(terminal: TerminalColors): PageColors {
  const theme = makeTheme(terminal);
  return {
    bg: css(theme.bg),
    fg: css(theme.fg),
    muted: css(theme.muted),
    accent: css(theme.accent),
    hairline: css(theme.hairline),
    field: css(theme.field),
    red: css(theme.red),
    green: css(theme.green),
    yellow: css(theme.yellow),
    magenta: css(theme.magenta),
    cyan: css(theme.cyan),
  };
}

function css([r, g, b, a]: Rgba): string {
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}
