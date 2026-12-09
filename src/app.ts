import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, TerminalColors, WebViewHandle, WebViewState } from "@zenbu-labs/pixel";
import { net, protocol } from "@zenbu-labs/pixel/electron";

import { renderDocument } from "./render";
import type { PageColors } from "./render";

const SCHEME = "md";
const POLL_MS = 300;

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

let page: WebViewHandle | null = null;
let watched: string | null = null;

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

page = root.loadURL(documentUrl(path.resolve(file)));
page.onChange(follow);

function follow(state: WebViewState): void {
  const shown = localMarkdown(state.url);
  watch(shown);
  root.setTitle(shown ? path.basename(shown) : state.title || state.url);
}

function watch(target: string | null): void {
  if (target === watched) return;
  if (watched) fs.unwatchFile(watched, onFileChange);
  watched = target;
  if (target) fs.watchFile(target, { interval: POLL_MS }, onFileChange);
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
  return new Response(renderDocument(source, path.basename(target), pageColors(root.info.colors)), {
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
  };
}

function css([r, g, b, a]: Rgba): string {
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}
