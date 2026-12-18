import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, TerminalColors } from "@zenbu-labs/pixel";
import { clipboard, nativeTheme, net, protocol, shell } from "@zenbu-labs/pixel/electron";

import { CLI_PID_ENV, parsePid, whenAnyExits } from "./alive";
import { likelyNeeds } from "./code-fences";
import { createDiagrams } from "./diagrams";
import { tidyPaints } from "./frames";
import { createHighlighter } from "./highlight";
import { History } from "./history";
import { commandFor } from "./keys";
import { LocalFiles, SCHEME } from "./local-files";
import { MAX_MARKDOWN_BYTES, NOT_FOUND, noticePage, readFailure, servingProblem } from "./notice";
import type { Notice } from "./notice";
import { PageCalls } from "./page-calls";
import { parsePageLink } from "./page-links";
import type { PageLink } from "./page-links";
import { Preview } from "./preview";
import { createPageRenderer } from "./render";
import type { PageColors } from "./render";
import { colorScheme } from "./scheme";
import { ScrollSync } from "./scroll-sync";
import { decodeSource } from "./source";
import { startSync } from "./sync";

const CLICK_MS = 1000;
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const SCROLL_INPUTS = new Set(["mouseWheel", "rawKeyDown", "mouseUp"]);

const CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "font-src data:",
  `img-src ${SCHEME}: https: http: data:`,
  `media-src ${SCHEME}: https: http: data:`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const file = process.argv[2];
if (!file) throw new Error("usage: pixel dist/app.js -- <file.md>");
const files = new LocalFiles(path.resolve(file), () => preview.file);

const highlighter = createHighlighter();
const diagrams = createDiagrams();
const render = createPageRenderer({ highlight: highlighter, diagram: diagrams });
// The hidden windows take most of a second to start.
void startWindowsFor(files.mainFile).catch(() => {});

async function startWindowsFor(target: string): Promise<void> {
  if (await servingProblem(target, MAX_MARKDOWN_BYTES)) return;
  const needs = likelyNeeds(decodeSource(await fs.promises.readFile(target)));
  if (needs.highlight) highlighter.start();
  if (needs.diagram) diagrams.start();
}

let lastInput = 0;
let typing = false;
let typingAsked = 0;

const root = createRoot({
  onKey(event) {
    const command = commandFor(event, typing);
    if (command === null) return;
    if (command.kind === "quit") root.stop();
    else history.travel(command.travel);
    return true;
  },
  onColors() {
    followTerminalScheme();
    preview.coloursChanged();
  },
});
followTerminalScheme();

const cliPid = parsePid(process.env[CLI_PID_ENV]);
whenAnyExits(cliPid === null ? [process.ppid] : [process.ppid, cliPid], () => root.stop());

const editors = startSync({
  onConnect: (reply) => scroll.connected(reply),
  onPosition: (position) => scroll.editorMoved(position),
});

protocol.handle(SCHEME, (request) => {
  const { pathname } = new URL(request.url);
  if (parsePageLink(request.url)) return notice(pathname, NOT_FOUND);
  const target = files.fileAt(pathname);
  return target === null ? notice(pathname, NOT_FOUND) : serve(target);
});

const view = root.loadURL(files.urlOf(files.mainFile), {
  onOpenWindow: ({ url }) => (keepInPane(url) ? "navigate" : "deny"),
});
tidyPaints(view.webContents);
const page = new PageCalls(view);
const history = new History(view.webContents.navigationHistory, page);
const scroll = new ScrollSync(page, editors, () => preview.realFile);
const preview = new Preview({
  page,
  render,
  files,
  scroll,
  colors: () => pageColors(root.info.colors),
  onOpened: (opened) => root.setTitle(path.basename(opened)),
});
view.webContents.on("will-navigate", (event) => {
  if (!keepInPane(event.url)) event.preventDefault();
  else preview.leaving();
});
view.webContents.on("input-event", (_event, input) => {
  if (input.type === "mouseUp" || input.type === "rawKeyDown") {
    lastInput = Date.now();
    askTyping();
  }
  if (SCROLL_INPUTS.has(input.type)) scroll.userScrolled();
});
view.webContents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
  if (!isMainFrame) return;
  page.closeOutline();
  history.paint();
  askTyping();
  scroll.userScrolled();
});
// dom-ready comes a few milliseconds after the page arrives, and did-finish-load waits for its images. Electron runs the
// scripts sent to one frame in the order they were sent, so every later call finds the page script.
view.webContents.on("dom-ready", () => {
  page.install();
  history.paint();
  askTyping();
  preview.parsed(view.webContents.getURL());
});
view.webContents.on("did-finish-load", () => preview.loaded());
view.onChange((state) => preview.wentTo(state.url));

// Whether the pane may show url. A link the user just clicked goes to the browser or the file manager instead;
// a page that navigates on its own, such as a meta refresh, opens nothing.
function keepInPane(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const command = parsePageLink(url);
  if (command) {
    if (clickedJustNow()) run(command);
    return false;
  }
  const target = new URL(url);
  const local = target.protocol === `${SCHEME}:`;
  const file = local ? files.fileAt(target.pathname) : null;
  if (local && files.isMarkdown(file ?? target.pathname)) return true;
  if (!clickedJustNow()) return false;
  if (file) shell.showItemInFolder(file);
  else if (!local && EXTERNAL_SCHEMES.has(target.protocol)) void shell.openExternal(target.href);
  return false;
}

function run(command: PageLink): void {
  switch (command.kind) {
    case "copy":
      return void copyBlock(command.block);
    case "travel":
      return history.travel({ kind: "entry", index: command.entry });
    case "malformed":
      return;
  }
}

// The page answers whether a text field has focus. A later question overrides an earlier answer, and a hung page
// answers false, so q always quits from it.
function askTyping(): void {
  const asked = ++typingAsked;
  void page.typing().then((answer) => {
    if (asked === typingAsked) typing = answer;
  });
}

function clickedJustNow(): boolean {
  return Date.now() - lastInput <= CLICK_MS;
}

async function copyBlock(block: number): Promise<void> {
  const text = await page.copiedText(block);
  if (text !== null) clipboard.writeText(text);
}

async function serve(target: string): Promise<Response> {
  if (!files.isMarkdown(target)) return serveFile(target);
  const served = await preview.serve(target);
  return served.kind === "stopped" ? new Response(null, { status: 503 }) : htmlResponse(served.html, served.status);
}

async function serveFile(target: string): Promise<Response> {
  const problem = await servingProblem(target, Infinity);
  if (problem) return notice(target, problem);
  return net.fetch(pathToFileURL(target).toString()).catch((error: unknown) => notice(target, readFailure(error)));
}

function notice(target: string, { status, reason }: Notice): Response {
  return htmlResponse(noticePage(target, reason, pageColors(root.info.colors)), status);
}

// no-store keeps Chromium from answering a traversal from a cache, so every visit is served here, where its generation
// is minted.
function htmlResponse(html: string, status: number): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": CSP,
      "cache-control": "no-store",
    },
  });
}

function followTerminalScheme(): void {
  nativeTheme.themeSource = colorScheme(makeTheme(root.info.colors).bg);
}

function pageColors(terminal: TerminalColors): PageColors {
  const theme = makeTheme(terminal);
  return {
    scheme: colorScheme(theme.bg),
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
