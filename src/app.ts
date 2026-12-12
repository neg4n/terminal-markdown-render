import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, TerminalColors } from "@zenbu-labs/pixel";
import { clipboard, nativeTheme, net, protocol, shell } from "@zenbu-labs/pixel/electron";

import { CLI_PID_ENV, parsePid, whenAnyExits } from "./alive";
import { likelyNeeds } from "./code-fences";
import { Coalesced, newest } from "./coalesce";
import { parseCopyLink } from "./copy";
import { createDiagrams } from "./diagrams";
import { createHighlighter } from "./highlight";
import {
  MAX_MARKDOWN_BYTES,
  NOT_FOUND,
  noticePage,
  readFailure,
  renderFailure,
  servingProblem,
} from "./notice";
import type { Notice } from "./notice";
import { decodePath, hasMarkdownExtension, resolveLocal } from "./paths";
import { PageCalls } from "./page-calls";
import { generationMeta } from "./page-script";
import { joinParts, type PageParts } from "./page-parts";
import { changesNothing, planUpdate } from "./plan";
import { createPageRenderer } from "./render";
import type { Late, PageColors, RenderedParts } from "./render";
import { colorScheme } from "./scheme";
import { decodeSource } from "./source";
import { startSync } from "./sync";
import { FileWatch, readSource } from "./watched-file";

const SCHEME = "md";
const CLICK_MS = 1000;
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const SCROLL_INPUTS = new Set(["mouseWheel", "rawKeyDown", "mouseUp"]);
const SYNC_EVERY_MS = 50;
const SYNC_SETTLE_MS = 150;
const HIGHLIGHT_WAIT_MS = 30;
const DIAGRAM_WAIT_MS = 30;
const FIRST_PAGE_WAITS = { highlightMs: HIGHLIGHT_WAIT_MS, diagramMs: DIAGRAM_WAIT_MS };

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
const mainFile = path.resolve(file);

const highlighter = createHighlighter();
const diagrams = createDiagrams();
const render = createPageRenderer({ highlight: highlighter, diagram: diagrams });
// The hidden windows take most of a second to start.
void startWindowsFor(mainFile).catch(() => {});

async function startWindowsFor(target: string): Promise<void> {
  if (await servingProblem(target, MAX_MARKDOWN_BYTES)) return;
  const needs = likelyNeeds(decodeSource(await fs.promises.readFile(target)));
  if (needs.highlight) highlighter.start();
  if (needs.diagram) diagrams.start();
}
interface Rendered {
  parts: PageParts;
  source: string;
  later: Promise<Late>[];
  controller: AbortController;
}
interface Answer {
  stat: string;
  page: Rendered | null;
}
interface Rendering {
  source: string;
  colorsKey: string;
  waitsForDiagrams: boolean;
  controller: AbortController;
  page: Promise<Rendered>;
}

type Reading =
  | { kind: "page"; page: Rendered; stat: string }
  | { kind: "notice"; notice: Notice; stat: string }
  | { kind: "stopped" };

interface Shown {
  file: string;
  parts: PageParts;
  source: string;
  generation: number;
  controller: AbortController;
}

const rendering = new Map<string, Rendering>();
const served = new Map<string, { navigation: number; first: Map<number, Answer>; latest: Map<number, Answer> }>();
const SERVED_PER_FILE = 4;
let screen: Shown | null = null;
let generations = 0;
let navigations = 0;
let reloadedAfterSave: string | null = null;
let updateAtLoad = false;
let lastInput = 0;
let syncedTo = "";
// The line an editor last asked for, until the user scrolls the preview. A reload goes back to it.
let clientLine: number | null = null;
// Where the user had scrolled the preview before a reload, which would otherwise start at the top.
let restoreLine: number | null = null;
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
    followTerminalScheme();
    void reload();
  },
});
followTerminalScheme();

const cliPid = parsePid(process.env[CLI_PID_ENV]);
whenAnyExits(cliPid === null ? [process.ppid] : [process.ppid, cliPid], () => root.stop());

const sync = startSync({
  onConnect(reply) {
    const shown = fileWatch.real;
    if (shown) reply({ file: shown });
  },
  onPosition({ file: target, line }) {
    if (target === fileWatch.real) followClient(line);
  },
});

protocol.handle(SCHEME, (request) => {
  const { pathname } = new URL(request.url);
  if (parseCopyLink(request.url)) return notice(pathname, NOT_FOUND);
  const target = localFile(pathname);
  return target === null ? notice(pathname, NOT_FOUND) : serve(target);
});

const view = root.loadURL(documentUrl(mainFile), {
  onOpenWindow: ({ url }) => (keepInPane(url) ? "navigate" : "deny"),
});
const page = new PageCalls(view);
const fileWatch = new FileWatch(requestUpdate);
view.webContents.on("will-navigate", (event) => {
  if (!keepInPane(event.url)) event.preventDefault();
  else {
    leaveScreen();
    navigations += 1;
  }
});
view.webContents.on("input-event", (_event, input) => {
  if (input.type === "mouseUp" || input.type === "rawKeyDown") lastInput = Date.now();
  if (SCROLL_INPUTS.has(input.type)) scheduleSync();
});
view.webContents.on("did-finish-load", () => {
  reloadedAfterSave = null;
  // Electron runs the scripts sent to one frame in the order they were sent, so the calls after this find the page
  // script.
  page.install();
  follow(view.webContents.getURL());
  takeServed(view.webContents.getURL());
  const line = clientLine ?? restoreLine;
  restoreLine = null;
  if (line !== null) scrollPreview(line);
});
view.onChange((state) => follow(state.url));

// Whether the pane may show url. A link the user just clicked goes to the browser or the file manager instead;
// a page that navigates on its own, such as a meta refresh, opens nothing.
function keepInPane(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const copy = parseCopyLink(url);
  if (copy) {
    if (copy.kind === "block" && clickedJustNow()) void copyBlock(copy.block);
    return false;
  }
  const target = new URL(url);
  const local = target.protocol === `${SCHEME}:`;
  const file = local ? localFile(target.pathname) : null;
  if (local && isMarkdown(file ?? target.pathname)) return true;
  if (!clickedJustNow()) return false;
  if (file) shell.showItemInFolder(file);
  else if (!local && EXTERNAL_SCHEMES.has(target.protocol)) void shell.openExternal(target.href);
  return false;
}

function clickedJustNow(): boolean {
  return Date.now() - lastInput <= CLICK_MS;
}

async function copyBlock(block: number): Promise<void> {
  const text = await page.copiedText(block);
  if (text !== null) clipboard.writeText(text);
}

// Syncs at most every SYNC_EVERY_MS while input keeps coming, and again SYNC_SETTLE_MS after it stops, until
// the position stops changing, so editors get where smooth scrolling comes to rest. Only input in the pane
// syncs, so a scroll an editor asked for never goes back to the editors.
function scheduleSync(): void {
  syncSoon ??= setTimeout(() => {
    syncSoon = undefined;
    void syncClients();
  }, SYNC_EVERY_MS);
  settleSync();
}

function settleSync(): void {
  clearTimeout(syncSettled);
  syncSettled = setTimeout(async () => {
    if (await syncClients()) settleSync();
  }, SYNC_SETTLE_MS);
}

// Sends the line at the top of the page to every editor when it changed; returns whether it sent.
async function syncClients(): Promise<boolean> {
  const shown = fileWatch.real;
  if (!shown || !sync.hasClients()) return false;
  const line = await page.topLine();
  if (line === null) return false;
  const target = `${line}:${shown}`;
  if (target === syncedTo) return false;
  syncedTo = target;
  clientLine = null;
  sync.send({ file: shown, line });
  return true;
}

function followClient(line: number): void {
  clientLine = line;
  scrollPreview(line);
}

const scrolls = new Coalesced<number>(scrollTo, newest);

function scrollPreview(line: number): void {
  scrolls.request(line);
}

async function scrollTo(line: number): Promise<void> {
  const shown = fileWatch.real;
  if (!shown) return;
  const top = await page.scrollToLine(line);
  if (top !== null && shown === fileWatch.real) syncedTo = `${top}:${shown}`;
}

function stale(shown: Shown): boolean {
  return screen !== shown || page.isLoading();
}

function follow(url: string): void {
  const shown = localMarkdown(url);
  if (!shown) return;
  const followed = fileWatch.follow(shown);
  if (followed.kind === "retargeted") retargeted(followed.real);
  if (followed.kind !== "opened") return;
  // A document opens at its top, so a click or key press that scrolls nothing sends nothing.
  syncedTo = `1:${followed.real}`;
  clientLine = null;
  restoreLine = null;
  scrolls.forget();
  root.setTitle(path.basename(shown));
  sync.send({ file: followed.real });
}

function retarget(): void {
  const followed = fileWatch.retarget();
  if (followed.kind === "retargeted") retargeted(followed.real);
}

function retargeted(real: string): void {
  clientLine = null;
  sync.send({ file: real });
}

async function reload(afterSave = false): Promise<void> {
  leaveScreen();
  navigations += 1;
  reloadedAfterSave = afterSave ? fileWatch.path : null;
  if (clientLine === null) restoreLine = (await page.topLine()) ?? restoreLine;
  page.reload();
}

type Update = "save" | "follow-up";

const updates = new Coalesced<Update>(runUpdate, (waiting, next) =>
  waiting === "save" || next === "save" ? "save" : "follow-up",
);

function requestUpdate(): void {
  updates.request("save");
}

function requestFollowUp(): void {
  updates.request("follow-up");
}

async function runUpdate(kind: Update): Promise<void> {
  const afterSave = kind === "save";
  await (afterSave ? update() : followUp()).catch(() => reload(afterSave));
}

async function update(): Promise<void> {
  retarget();
  if (page.isLoading()) {
    updateAtLoad = true;
    return;
  }
  const shown = screen;
  if (!shown || shown.file !== fileWatch.path) return reload(true);
  shown.controller.abort();
  const reading = await readPage(shown.file, true);
  if (stale(shown)) {
    requestUpdate();
    return;
  }
  if (reading.kind !== "page") return reload(true);
  return patchScreen(shown, reading.page, true);
}

async function followUp(): Promise<void> {
  const shown = screen;
  if (!shown) return;
  const { controller } = shown;
  let rendered: RenderedParts;
  try {
    rendered = await render(shown.source, path.basename(shown.file), pageColors(root.info.colors), {
      signal: controller.signal,
      waits: FIRST_PAGE_WAITS,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    throw error;
  }
  if (stale(shown) || updates.waiting === "save") return;
  const { later, ...parts } = rendered;
  return patchScreen(shown, { parts, source: shown.source, later, controller }, false);
}

async function patchScreen(shown: Shown, next: Rendered, afterSave: boolean): Promise<void> {
  const plan = planUpdate(shown.parts, next.parts);
  if (plan.kind === "reload") return reload(afterSave);
  if (changesNothing(plan.patch)) return onScreen(shown.file, shown.generation, next);
  const generation = ++generations;
  const applied = await page.patch(plan.patch, shown.generation, generation);
  if (stale(shown)) {
    if (afterSave) requestUpdate();
    return;
  }
  if (!applied) return reload(afterSave);
  onScreen(shown.file, generation, next);
}

function onScreen(file: string, generation: number, { parts, source, later, controller }: Rendered): void {
  if (screen?.controller !== controller) screen?.controller.abort();
  const shown: Shown = { file, parts, source, generation, controller };
  screen = shown;
  for (const pending of later) {
    pending.then(
      ({ cached }) => {
        if (cached && screen === shown) requestFollowUp();
      },
      () => {},
    );
  }
}

function leaveScreen(): void {
  screen?.controller.abort();
  screen = null;
}

function takeServed(url: string): void {
  const target = localMarkdown(url);
  const answers = target === null ? undefined : served.get(target);
  served.clear();
  leaveScreen();
  const navigation = (navigations += 1);
  void page.generation().then((generation) => {
    if (navigation !== navigations) return;
    const saved = updateAtLoad;
    updateAtLoad = false;
    const answer =
      generation === null ? undefined : (answers?.first.get(generation) ?? answers?.latest.get(generation));
    if (target === null || generation === null || !answer) {
      if (saved) requestUpdate();
      return;
    }
    if (answer.page) onScreen(target, generation, answer.page);
    if (target === fileWatch.path) fileWatch.recheckSince(answer.stat);
  });
}

function remember(target: string, generation: number, answer: Answer, navigation: number): void {
  const answers = served.get(target);
  if (!answers || answers.navigation !== navigation) {
    const first = answers?.first ?? new Map<number, Answer>();
    first.set(generation, answer);
    served.set(target, { navigation, first, latest: answers?.latest ?? new Map<number, Answer>() });
    return;
  }
  answers.latest.set(generation, answer);
  for (const oldest of answers.latest.keys()) {
    if (answers.latest.size <= SERVED_PER_FILE) break;
    answers.latest.delete(oldest);
  }
}

function stamped(html: string, generation: number): string {
  return html.replace("<head>", () => `<head>${generationMeta(generation)}`);
}

async function serve(target: string): Promise<Response> {
  if (!isMarkdown(target)) return serveFile(target);
  const navigation = navigations;
  const reading = await readPage(target, target === reloadedAfterSave);
  switch (reading.kind) {
    case "page": {
      const generation = ++generations;
      remember(target, generation, { page: reading.page, stat: reading.stat }, navigation);
      return htmlResponse(stamped(joinParts(reading.page.parts), generation), 200);
    }
    case "notice": {
      const generation = ++generations;
      remember(target, generation, { page: null, stat: reading.stat }, navigation);
      const { status, reason } = reading.notice;
      return htmlResponse(stamped(noticePage(target, reason, pageColors(root.info.colors)), generation), status);
    }
    case "stopped":
      return new Response(null, { status: 503 });
  }
}

async function readPage(target: string, waitsForDiagrams: boolean): Promise<Reading> {
  const read = await readSource(target);
  if (read.kind === "notice") return read;
  const job = renderingOf(target, read.source, pageColors(root.info.colors), waitsForDiagrams);
  try {
    return { kind: "page", page: await job.page, stat: read.stat };
  } catch (error) {
    if (job.controller.signal.aborted) return { kind: "stopped" };
    return { kind: "notice", notice: renderFailure(error), stat: read.stat };
  }
}

function renderingOf(target: string, source: string, colors: PageColors, waitsForDiagrams: boolean): Rendering {
  const colorsKey = JSON.stringify(colors);
  const current = rendering.get(target);
  if (current?.source === source && current.colorsKey === colorsKey) {
    if (current.waitsForDiagrams || !waitsForDiagrams) return current;
  } else current?.controller.abort();
  const controller = new AbortController();
  const waits = waitsForDiagrams ? { highlightMs: HIGHLIGHT_WAIT_MS } : FIRST_PAGE_WAITS;
  const job: Rendering = {
    source,
    colorsKey,
    waitsForDiagrams,
    controller,
    page: (async () => {
      const title = path.basename(target);
      const first = await render(source, title, colors, { signal: controller.signal, waits });
      const done = first.kind === "patchable" || first.later.length === 0;
      const { later, ...parts } = done ? first : await render(source, title, colors, { signal: controller.signal });
      return { parts, source, later, controller };
    })(),
  };
  rendering.set(target, job);
  const forget = (): void => {
    if (rendering.get(target) === job) rendering.delete(target);
  };
  job.page.then(forget, forget);
  return job;
}

async function serveFile(target: string): Promise<Response> {
  const problem = await servingProblem(target, Infinity);
  if (problem) return notice(target, problem);
  return net.fetch(pathToFileURL(target).toString()).catch((error: unknown) => notice(target, readFailure(error)));
}

function notice(target: string, { status, reason }: Notice): Response {
  return htmlResponse(noticePage(target, reason, pageColors(root.info.colors)), status);
}

function htmlResponse(html: string, status: number): Response {
  return new Response(html, {
    status,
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
  const target = localFile(parsed.pathname);
  return target !== null && isMarkdown(target) ? target : null;
}

function localFile(pathname: string): string | null {
  const decoded = decodePath(pathname);
  return decoded === null ? null : resolveLocal(decoded, fileWatch.path ?? mainFile);
}

function isMarkdown(target: string): boolean {
  return target === mainFile || hasMarkdownExtension(target);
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
