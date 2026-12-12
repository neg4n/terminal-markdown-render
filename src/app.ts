import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, TerminalColors, WebViewHandle } from "@zenbu-labs/pixel";
import { clipboard, nativeTheme, net, protocol, shell } from "@zenbu-labs/pixel/electron";

import { CLI_PID_ENV, parsePid, whenAnyExits } from "./alive";
import { likelyNeeds } from "./code-fences";
import { copyHref, parseCopyLink } from "./copy";
import { createDiagrams } from "./diagrams";
import { createHighlighter } from "./highlight";
import {
  MAX_MARKDOWN_BYTES,
  NOT_FOUND,
  noticePage,
  readFailure,
  renderFailure,
  servingProblem,
  servingStats,
} from "./notice";
import type { Notice } from "./notice";
import { decodePath, hasMarkdownExtension, resolveLocal } from "./paths";
import { applyPatch, GENERATION, generationMeta, INSTALL, scrollToLine, TOP_LINE } from "./page-script";
import { joinParts, type PageParts } from "./page-parts";
import { changesNothing, planUpdate } from "./plan";
import { createPageRenderer } from "./render";
import type { Late, PageColors, RenderedParts } from "./render";
import { colorScheme } from "./scheme";
import { decodeSource } from "./source";
import { startSync } from "./sync";

const SCHEME = "md";
const POLL_MS = 100;
const CLICK_MS = 1000;
const COPIED_MS = 2000;
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const SCROLL_INPUTS = new Set(["mouseWheel", "rawKeyDown", "mouseUp"]);
const SYNC_EVERY_MS = 50;
const SYNC_SETTLE_MS = 150;
const PATCH_MS = 2000;
const CALL_MS = 500;
const SETTLE_STEP_MS = 5;
const EMPTY_MS = 40;
const SETTLE_MS = 150;
const READS = 3;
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
let updating = false;
let saveWaiting = false;
let followUpWaiting = false;
let reloadedAfterSave: string | null = null;
let updateAtLoad = false;
let page: WebViewHandle | null = null;
let watched: string | null = null;
// watched as a realpath, the name editors know the file by
let shownFile: string | null = null;
let lastStat = "";
let checking = false;
let checkAgain = false;
const directories = new Map<string, fs.FSWatcher>();
let lastInput = 0;
let syncedTo = "";
// The line an editor last asked for, until the user scrolls the preview. A reload goes back to it.
let clientLine: number | null = null;
// Where the user had scrolled the preview before a reload, which would otherwise start at the top.
let restoreLine: number | null = null;
let pendingLine: number | null = null;
let applying = false;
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
    if (shownFile) reply({ file: shownFile });
  },
  onPosition({ file: target, line }) {
    if (target === shownFile) followClient(line);
  },
});

protocol.handle(SCHEME, (request) => {
  const { pathname } = new URL(request.url);
  if (parseCopyLink(request.url)) return notice(pathname, NOT_FOUND);
  const target = localFile(pathname);
  return target === null ? notice(pathname, NOT_FOUND) : serve(target);
});

page = root.loadURL(documentUrl(mainFile), {
  onOpenWindow: ({ url }) => (keepInPane(url) ? "navigate" : "deny"),
});
page.webContents.on("will-navigate", (event) => {
  if (!keepInPane(event.url)) event.preventDefault();
  else {
    leaveScreen();
    navigations += 1;
  }
});
page.webContents.on("input-event", (_event, input) => {
  if (input.type === "mouseUp" || input.type === "rawKeyDown") lastInput = Date.now();
  if (SCROLL_INPUTS.has(input.type)) scheduleSync();
});
page.webContents.on("did-finish-load", () => {
  reloadedAfterSave = null;
  void callPage(INSTALL, CALL_MS);
  if (page) {
    follow(page.webContents.getURL());
    takeServed(page.webContents.getURL());
  }
  const line = clientLine ?? restoreLine;
  restoreLine = null;
  if (line !== null) scrollPreview(line);
});
page.onChange((state) => follow(state.url));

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
  const text = await callPage(copyScript(copyHref(block)), CALL_MS);
  if (typeof text === "string") clipboard.writeText(text);
}

function copyScript(href: string): string {
  return `(() => {
  const button = document.querySelector(${JSON.stringify(`a.copy[href="${href}"]`)});
  const pre = button?.previousElementSibling;
  if (!pre || pre.localName !== "pre") return null;
  button.classList.add("copied");
  clearTimeout(button.copiedTimer);
  button.copiedTimer = setTimeout(() => button.classList.remove("copied"), ${COPIED_MS});
  return pre.textContent.replace(/\\n$/, "");
})()`;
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
  const shown = shownFile;
  if (!shown || !sync.hasClients()) return false;
  const line = await evaluate(TOP_LINE, CALL_MS);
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

function scrollPreview(line: number): void {
  pendingLine = line;
  void applyPending();
}

async function applyPending(): Promise<void> {
  if (applying) return;
  applying = true;
  try {
    while (pendingLine !== null && shownFile) {
      const shown = shownFile;
      const line = pendingLine;
      pendingLine = null;
      const top = await evaluate(scrollToLine(line), CALL_MS);
      if (top !== null && shown === shownFile) syncedTo = `${top}:${shown}`;
    }
  } finally {
    applying = false;
  }
}

async function evaluate(expression: string, ms: number): Promise<number | null> {
  const value = await callPage(expression, ms);
  return typeof value === "number" ? value : null;
}

const NO_ANSWER: unique symbol = Symbol("no answer");

function loading(): boolean {
  return page?.webContents.isLoading() ?? false;
}

function stale(shown: Shown): boolean {
  return screen !== shown || loading();
}

function callPage(script: string, ms: number): Promise<unknown> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(NO_ANSWER), ms);
    const answer = (value: unknown): void => {
      clearTimeout(timer);
      resolve(value);
    };
    try {
      if (!page) answer(NO_ANSWER);
      else page.webContents.executeJavaScript(script).then(answer, () => answer(NO_ANSWER));
    } catch {
      answer(NO_ANSWER);
    }
  });
}

function follow(url: string): void {
  const shown = localMarkdown(url);
  if (!shown) return;
  if (shown === watched) {
    retarget();
    return;
  }
  if (watched) fs.unwatchFile(watched, onFileChange);
  watched = shown;
  shownFile = realpath(shown);
  lastStat = statKeySync(shown);
  watchDirectories();
  // A document opens at its top, so a click or key press that scrolls nothing sends nothing.
  syncedTo = `1:${shownFile}`;
  clientLine = null;
  restoreLine = null;
  pendingLine = null;
  fs.watchFile(shown, { interval: POLL_MS }, onFileChange);
  root.setTitle(path.basename(shown));
  sync.send({ file: shownFile });
}

function retarget(): void {
  if (!watched) return;
  const real = realpath(watched);
  if (real === shownFile) return;
  shownFile = real;
  watchDirectories();
  clientLine = null;
  sync.send({ file: real });
}

function realpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

function onFileChange(): void {
  checkFile();
}

// The directory, not the file: an editor that saves by renaming a new file over the old one replaces the file a
// watcher on it would follow. Any event checks, whatever file it names: platforms differ in the name they report,
// some report none, and on a volume that ignores case the name on disk can differ from the one the file was opened
// by.
function watchDirectories(): void {
  const wanted = new Set<string>();
  for (const target of [watched, shownFile]) {
    if (target) wanted.add(path.dirname(target));
  }
  for (const [directory, watcher] of directories) {
    if (wanted.has(directory)) continue;
    watcher.close();
    directories.delete(directory);
  }
  for (const directory of wanted) {
    if (!directories.has(directory)) watchDirectory(directory);
  }
}

function watchDirectory(directory: string): void {
  let watcher: fs.FSWatcher;
  try {
    watcher = fs.watch(directory, { persistent: false }, checkFile);
  } catch {
    return;
  }
  watcher.on("error", () => {
    watcher.close();
    if (directories.get(directory) === watcher) directories.delete(directory);
  });
  directories.set(directory, watcher);
}

function unwatchDirectories(): void {
  for (const watcher of directories.values()) watcher.close();
  directories.clear();
}
process.on("exit", unwatchDirectories);

function checkFile(): void {
  if (checking) {
    checkAgain = true;
    return;
  }
  checking = true;
  void (async () => {
    do {
      checkAgain = false;
      const target = watched;
      if (!target) break;
      const stat = await statOf(target);
      if (target !== watched || stat.key === lastStat) continue;
      const settled = await settledStat(target, stat);
      if (target !== watched || settled === lastStat) continue;
      lastStat = settled;
      requestUpdate();
    } while (checkAgain);
    checking = false;
  })();
}

async function settledStat(target: string, first: FileStat): Promise<string> {
  let stat = first;
  let truncated = first.empty;
  let same = 0;
  for (let waited = 0; waited < SETTLE_MS; waited += SETTLE_STEP_MS) {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_STEP_MS));
    const next = await statOf(target);
    same = next.key === stat.key ? same + SETTLE_STEP_MS : 0;
    stat = next;
    truncated ||= stat.empty;
    if (same >= (truncated ? EMPTY_MS : SETTLE_STEP_MS)) break;
  }
  return stat.key;
}

interface FileStat {
  key: string;
  empty: boolean;
}

async function statOf(target: string): Promise<FileStat> {
  try {
    const stats = await fs.promises.stat(target);
    return { key: keyOf(stats), empty: stats.size === 0 };
  } catch {
    return { key: UNREADABLE, empty: false };
  }
}

function statKeySync(target: string): string {
  try {
    return keyOf(fs.statSync(target));
  } catch {
    return UNREADABLE;
  }
}

const UNREADABLE = "unreadable";

function keyOf({ dev, ino, mode, uid, gid, size, mtimeMs, ctimeMs, birthtimeMs }: fs.Stats): string {
  return [dev, ino, mode, uid, gid, size, mtimeMs, ctimeMs, birthtimeMs].join(":");
}

async function reload(afterSave = false): Promise<void> {
  leaveScreen();
  navigations += 1;
  reloadedAfterSave = afterSave ? watched : null;
  if (clientLine === null) restoreLine = (await evaluate(TOP_LINE, CALL_MS)) ?? restoreLine;
  try {
    page?.reload();
  } catch {
  }
}

function requestUpdate(): void {
  saveWaiting = true;
  runUpdates();
}

function requestFollowUp(): void {
  followUpWaiting = true;
  runUpdates();
}

function runUpdates(): void {
  if (updating) return;
  updating = true;
  void (async () => {
    while (saveWaiting || followUpWaiting) {
      const afterSave = saveWaiting;
      saveWaiting = false;
      followUpWaiting = false;
      await (afterSave ? update() : followUp()).catch(() => reload(afterSave));
    }
    updating = false;
  })();
}

async function update(): Promise<void> {
  retarget();
  if (loading()) {
    updateAtLoad = true;
    return;
  }
  const shown = screen;
  if (!shown || !page || shown.file !== watched) return reload(true);
  shown.controller.abort();
  const reading = await readPage(shown.file, true);
  if (stale(shown)) {
    saveWaiting = true;
    return;
  }
  if (reading.kind !== "page") return reload(true);
  return patchScreen(shown, reading.page, true);
}

async function followUp(): Promise<void> {
  const shown = screen;
  if (!shown || !page) return;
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
  if (stale(shown) || saveWaiting) return;
  const { later, ...parts } = rendered;
  return patchScreen(shown, { parts, source: shown.source, later, controller }, false);
}

async function patchScreen(shown: Shown, next: Rendered, afterSave: boolean): Promise<void> {
  const plan = planUpdate(shown.parts, next.parts);
  if (plan.kind === "reload") return reload(afterSave);
  if (changesNothing(plan.patch)) return onScreen(shown.file, shown.generation, next);
  const generation = ++generations;
  const applied = await callPage(applyPatch(plan.patch, shown.generation, generation), PATCH_MS);
  if (stale(shown)) {
    saveWaiting ||= afterSave;
    return;
  }
  if (applied !== true) return reload(afterSave);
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
  void callPage(GENERATION, CALL_MS).then((generation) => {
    if (navigation !== navigations) return;
    const saved = updateAtLoad;
    updateAtLoad = false;
    const answer =
      typeof generation === "number" ? (answers?.first.get(generation) ?? answers?.latest.get(generation)) : undefined;
    if (target === null || typeof generation !== "number" || !answer) {
      if (saved) requestUpdate();
      return;
    }
    if (answer.page) onScreen(target, generation, answer.page);
    if (target !== watched) return;
    lastStat = answer.stat;
    checkFile();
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

async function readSource(
  target: string,
): Promise<{ kind: "source"; source: string; stat: string } | { kind: "notice"; notice: Notice; stat: string }> {
  for (let reads = 1; ; reads += 1) {
    const checked = await servingStats(target, MAX_MARKDOWN_BYTES);
    if (checked.kind === "problem") return { kind: "notice", notice: checked.notice, stat: (await statOf(target)).key };
    const stat = keyOf(checked.stats);
    let source: string;
    try {
      source = decodeSource(await fs.promises.readFile(target));
    } catch (error) {
      return { kind: "notice", notice: readFailure(error), stat };
    }
    if (reads === READS || (await statOf(target)).key === stat) return { kind: "source", source, stat };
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
  return decoded === null ? null : resolveLocal(decoded, watched ?? mainFile);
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
