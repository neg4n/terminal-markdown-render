import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, TerminalColors, WebViewHandle, WebViewState } from "@zenbu-labs/pixel";
import { net, protocol, shell } from "@zenbu-labs/pixel/electron";

import { createHighlighter } from "./highlight";
import { scrollNvim } from "./nvim";
import { createRenderer } from "./render";
import type { PageColors } from "./render";

const SCHEME = "md";
const POLL_MS = 100;
const CLICK_MS = 1000;
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const SCROLL_INPUTS = new Set(["mouseWheel", "rawKeyDown", "mouseUp"]);
const SYNC_EVERY_MS = 50;
const SYNC_SETTLE_MS = 150;

// The source line at the top of the viewport, read from the <!--line:N--> markers render.ts puts before each
// block. Inside a block it interpolates by how far the block has scrolled past the top. The last marker has no
// element after it and stands for the document end.
const TOP_LINE = `(() => {
  if (scrollY === 0) return 1;
  const marks = [];
  for (const node of document.body.childNodes) {
    const match = node.nodeType === Node.COMMENT_NODE ? /^line:(\\d+)$/.exec(node.data) : null;
    if (!match) continue;
    const next = node.nextElementSibling;
    const top = next ? next.getBoundingClientRect().top : document.documentElement.scrollHeight - scrollY;
    marks.push([Number(match[1]), top]);
  }
  const at = marks.findLastIndex(([, top]) => top <= 0);
  if (at < 0) return 1;
  const [line, top] = marks[at];
  const next = marks[at + 1];
  if (!next) return line;
  return Math.floor(line + ((next[0] - line) * -top) / (next[1] - top));
})()`;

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
let page: WebViewHandle | null = null;
let watched: string | null = null;
let lastInput = 0;
let syncedTo = "";
let syncSoon: NodeJS.Timeout | undefined;
let syncSettled: NodeJS.Timeout | undefined;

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
  if (input.type === "mouseUp" || input.type === "rawKeyDown") lastInput = Date.now();
  if (SCROLL_INPUTS.has(input.type)) scheduleSync();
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

// Syncs at most every SYNC_EVERY_MS while input keeps coming, and once more after it stops so Neovim gets
// where smooth scrolling comes to rest.
function scheduleSync(): void {
  syncSoon ??= setTimeout(() => {
    syncSoon = undefined;
    void syncNvim();
  }, SYNC_EVERY_MS);
  clearTimeout(syncSettled);
  syncSettled = setTimeout(() => void syncNvim(), SYNC_SETTLE_MS);
}

async function syncNvim(): Promise<void> {
  const shown = watched;
  if (!shown || !page) return;
  const line: unknown = await page.webContents.executeJavaScript(TOP_LINE).catch(() => null);
  if (typeof line !== "number") return;
  const target = `${line}:${shown}`;
  if (target === syncedTo) return;
  syncedTo = target;
  scrollNvim(shown, line);
}

function follow(state: WebViewState): void {
  const shown = localMarkdown(state.url);
  if (!shown || shown === watched) return;
  if (watched) fs.unwatchFile(watched, onFileChange);
  watched = shown;
  // A document opens at its top, so a click or key press that scrolls nothing sends nothing.
  syncedTo = `1:${shown}`;
  fs.watchFile(shown, { interval: POLL_MS }, onFileChange);
  root.setTitle(path.basename(shown));
}

function onFileChange(current: fs.Stats, previous: fs.Stats): void {
  if (current.mtimeMs !== previous.mtimeMs) page?.reload();
}

async function serve(target: string): Promise<Response> {
  if (!fs.existsSync(target)) {
    return new Response(`Not found: ${target}`, {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (!isMarkdown(target)) return net.fetch(pathToFileURL(target).toString());
  const source = await fs.promises.readFile(target, "utf8");
  const html = await render(source, path.basename(target), pageColors(root.info.colors));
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
