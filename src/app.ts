import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, TerminalColors, WebViewHandle } from "@zenbu-labs/pixel";
import { clipboard, nativeTheme, net, protocol, shell } from "@zenbu-labs/pixel/electron";

import { CLI_PID_ENV, parsePid, whenAnyExits } from "./alive";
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
import { createPageRenderer, likelyNeeds } from "./render";
import type { PageColors, RenderedParts } from "./render";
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
// How long a patch may take before the app reloads the page without its answer, and how long any other call to the
// page may take before the app goes on without its answer.
const PATCH_MS = 2000;
const CALL_MS = 500;
// A changed file is shown once two stats SETTLE_STEP_MS apart agree, one seen empty meanwhile once it stayed the
// same for EMPTY_MS, or as it is after SETTLE_MS: an editor that writes in place truncates the file and writes it
// in parts.
const SETTLE_STEP_MS = 5;
const EMPTY_MS = 40;
const SETTLE_MS = 150;
// How many times a file that changed while it was read is read in all. A file that keeps changing is shown as the
// last read found it.
const READS = 3;
// How long a render of a page that can be patched waits for code highlighting it has to ask for. The page shows
// without what is not back by then, and an update colours it once it is. A page that cannot be patched waits for all
// of it.
const HIGHLIGHT_WAIT_MS = 30;
// How long the first page of a document that can be patched waits for diagrams it has to draw. Those not drawn by
// then show as code, and an update draws each in once it is. An update after a save waits for its diagrams, so an
// edited diagram goes from one drawing to the next.
const DIAGRAM_WAIT_MS = 30;
const FIRST_PAGE_WAITS = { highlightWait: HIGHLIGHT_WAIT_MS, diagramWait: DIAGRAM_WAIT_MS };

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
// The file the preview was started with renders as Markdown whatever its extension.
const mainFile = path.resolve(file);

const highlighter = createHighlighter();
const diagrams = createDiagrams();
const render = createPageRenderer({ highlight: highlighter, diagram: diagrams });
// The hidden windows take most of a second to start, so the ones the main file needs start now, alongside the
// pane, instead of when its first render asks for them.
void startWindowsFor(mainFile).catch(() => {});

async function startWindowsFor(target: string): Promise<void> {
  if (await servingProblem(target, MAX_MARKDOWN_BYTES)) return;
  const needs = likelyNeeds(decodeSource(await fs.promises.readFile(target)));
  if (needs.highlight) highlighter.start();
  if (needs.diagram) diagrams.start();
}
interface Rendered {
  parts: PageParts;
  // The Markdown the page was rendered from.
  source: string;
  // See RenderedParts.
  later: Promise<boolean>[];
  // Aborting it stops what `later` has not sent yet.
  controller: AbortController;
}
// A page served, with the stat key its file had before the page read it, and the page's parts, or null for a notice.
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

// What reading and rendering a Markdown file gave: its page with the stat key the file had before it was read, a
// notice that says why it has none with the stat key the file had, or nothing because a render of other content for the file stopped this one.
type Reading =
  | { kind: "page"; page: Rendered; stat: string }
  | { kind: "notice"; notice: Notice; stat: string }
  | { kind: "stopped" };

// A page served or patched, with the Markdown it was rendered from, the generation the app gave it, and the
// controller that stops its late highlighting and drawing.
interface Shown {
  file: string;
  parts: PageParts;
  source: string;
  generation: number;
  controller: AbortController;
}

// The render in progress for each file, so a request for the same content can share it and a request for other
// content can stop it.
const rendering = new Map<string, Rendering>();
// The answers lately served for each file, by the generation stamped in each, until a page finishes loading and takes
// the one it was built from. A document that shows itself as an image is served again for each image, so the latest
// answers need not hold the page's: the first answer after each navigation, which is the page the pane loads, is
// kept, and the latest SERVED_PER_FILE after it.
const served = new Map<string, { navigation: number; first: Map<number, Answer>; latest: Map<number, Answer> }>();
const SERVED_PER_FILE = 4;
// The page on screen, when it is a page of the watched file that a save can patch.
let screen: Shown | null = null;
let generations = 0;
// Counts the navigations, so the answer of a page that is being replaced is not taken for the next one's.
let navigations = 0;
// Whether an update runs, and what waits for it: an update after a save, a follow-up of the page on screen.
let updating = false;
let saveWaiting = false;
let followUpWaiting = false;
// The file a reload that follows a save reloads: its render waits for diagrams.
let reloadedAfterSave: string | null = null;
// Whether an update found a page loading and left it to the load.
let updateAtLoad = false;
let page: WebViewHandle | null = null;
let watched: string | null = null;
// watched as a realpath, the name editors know the file by
let shownFile: string | null = null;
// The stat of watched as last seen, by the poll, after an event in its directory, or as the answer the page on screen
// was built from read it. A change updates the page.
let lastStat = "";
let checking = false;
let checkAgain = false;
// A watcher for each directory that holds watched or shownFile.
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

// A SIGKILL of the CLI or of pixel's launcher reaches nobody, so the app checks that both are still running.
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
  // A copy button's link reaches here only if something loads it as a resource, and it names no file.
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
  // The page evaluates scripts in the order they are sent, so this runs before any call below.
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
  // An undecodable path names no file: a Markdown link to it shows the not found page, any other reveals nothing.
  const file = local ? localFile(target.pathname) : null;
  if (local && isMarkdown(file ?? target.pathname)) return true;
  if (!clickedJustNow()) return false;
  if (file) shell.showItemInFolder(file);
  else if (!local && EXTERNAL_SCHEMES.has(target.protocol)) void shell.openExternal(target.href);
  return false;
}

// Whether a navigation follows the user's click or key press rather than the page navigating on its own.
function clickedJustNow(): boolean {
  return Date.now() - lastInput <= CLICK_MS;
}

// Copies the text of a code block, without its final newline, and marks its button as copied for a moment.
async function copyBlock(block: number): Promise<void> {
  const text = await callPage(copyScript(copyHref(block)), CALL_MS);
  if (typeof text === "string") clipboard.writeText(text);
}

// Finds the button by its href and reads the pre before it. A second copy within COPIED_MS restarts the timer.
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

// One scroll at a time; lines that arrive meanwhile collapse into the newest, which follows once the page answered
// the scroll before or the answer was given up on.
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

// Whether the pane is loading a page. A call made now reaches that page once it has loaded, if it is answered.
function loading(): boolean {
  return page?.webContents.isLoading() ?? false;
}

// Whether `shown` is no longer the page a call to the page reaches.
function stale(shown: Shown): boolean {
  return screen !== shown || loading();
}

// What the page gives for script, or NO_ANSWER when there is no page, the call throws or rejects, as it does for a
// page that is gone, or no answer comes within ms. An answer that comes later is dropped. Never rejects.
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
  try {
    fs.watchFile(shown, { interval: POLL_MS }, onFileChange);
  } catch {
    // fs.watchFile throws for a path it cannot take. The document still shows; it does not reload on change.
  }
  root.setTitle(path.basename(shown));
  sync.send({ file: shownFile });
}

// A symlink pointed at another file shows that file, which editors know by its own real path. The line an
// editor asked for belonged to the previous file; editors answer the announcement with their line.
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

// fs.watchFile calls this only when the stat changed, and libuv leaves atime out of the comparison, so reading
// the file does not get here. The mtime alone can stay the same: a file moved away and back, a chmod.
function onFileChange(): void {
  checkFile();
}

// The poll sees a save up to POLL_MS late, so an event in the directory of the file checks it at once. The
// directory, not the file: an editor that saves by renaming a new file over the old one replaces the file a
// watcher on it would follow. Any event checks, whatever file it names: platforms differ in the name they report,
// some report none, and on a volume that ignores case the name on disk can differ from the one the file was opened
// by. The stat decides whether the file changed. Without a watcher, the poll alone sees saves.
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

// Updates the page when the stat of the watched file differs from the one last seen, once the file has settled.
// One check at a time, so the events of one save and the poll that sees it too compare in order, and the save
// updates the page once. Nothing in a check rejects: a file that cannot be stat'ed has a stat key of its own.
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

// The stat key of target once it stops changing, starting from its stat `first`. A file seen empty is being
// written from its start, so what follows the empty file waits EMPTY_MS too.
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
  // What libuv's poll compares, but for atime. A file that cannot be read compares as one more state.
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

// Never rejects.
async function reload(afterSave = false): Promise<void> {
  leaveScreen();
  navigations += 1;
  reloadedAfterSave = afterSave ? watched : null;
  // A page still loading has no top line yet, and the line read before its load is kept.
  if (clientLine === null) restoreLine = (await evaluate(TOP_LINE, CALL_MS)) ?? restoreLine;
  try {
    page?.reload();
  } catch {
    // A page that is gone has nothing to reload.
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

// One update at a time. Saves that arrive meanwhile collapse into one more update, and so do follow-ups; an update
// after a save takes the place of a follow-up waiting with it, as its render finds what the follow-up would add in
// the caches. An update that throws reloads, and a reload never rejects.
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

// Patches the blocks of the page on screen that the file's new page changes, or reloads when it cannot: the page
// on screen has no parts, as a notice has none; the file has no page now; the new page has another shell or a
// block that does not stand on its own; the page refuses the patch. A page that changed meanwhile is planned
// against again. A symlink pointed elsewhere is followed first, as a load follows it, so that the file announced,
// synced and watched is the one the page shows. While a page loads, the load shows the change; see takeServed.
async function update(): Promise<void> {
  retarget();
  if (loading()) {
    updateAtLoad = true;
    return;
  }
  const shown = screen;
  if (!shown || !page || shown.file !== watched) return reload(true);
  // What the page has still to highlight or draw is out of date; the new render sends what it needs itself.
  shown.controller.abort();
  const reading = await readPage(shown.file, true);
  if (stale(shown)) {
    saveWaiting = true;
    return;
  }
  if (reading.kind !== "page") return reload(true);
  return patchScreen(shown, reading.page, true);
}

// Renders the page on screen again from the Markdown it was built from, with what the caches got since, and patches
// what changed. A page replaced meanwhile, or one a save is about to replace, is left as it is.
async function followUp(): Promise<void> {
  const shown = screen;
  if (!shown || !page) return;
  const { controller } = shown;
  let rendered: RenderedParts;
  try {
    rendered = await render(
      shown.source,
      path.basename(shown.file),
      pageColors(root.info.colors),
      controller.signal,
      FIRST_PAGE_WAITS,
    );
  } catch (error) {
    if (controller.signal.aborted) return;
    throw error;
  }
  if (stale(shown) || saveWaiting) return;
  const { later, ...parts } = rendered;
  return patchScreen(shown, { parts, source: shown.source, later, controller }, false);
}

// Patches the page on screen into `next`, or reloads when it cannot. A `next` that is the page on screen as it is
// takes its place without a patch. When the page was replaced or another started loading meanwhile, an update after
// a save runs again.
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

// Sets the page on screen. The highlighting and drawing its render stopped waiting for go on and fill the caches.
// Each of them that puts something there while the page is still on screen brings a follow-up, which renders the page
// again and patches it. That render waits for the rest as briefly as the first page did, so what comes in together
// shows in one patch. Only a page that can be patched has any.
function onScreen(file: string, generation: number, { parts, source, later, controller }: Rendered): void {
  if (screen?.controller !== controller) screen?.controller.abort();
  const shown: Shown = { file, parts, source, generation, controller };
  screen = shown;
  for (const pending of later) {
    pending.then(
      (cached) => {
        if (cached && screen === shown) requestFollowUp();
      },
      () => {},
    );
  }
}

// The page on screen is gone, or about to be, and stops its late highlighting and drawing.
function leaveScreen(): void {
  screen?.controller.abort();
  screen = null;
}

// The page that finished loading can be patched when the app knows the parts of the answer it was built from, which
// the page tells by the generation stamped in it. A page with no stamp the app knows is reloaded on the next save, or
// now when a save came while it loaded.
function takeServed(url: string): void {
  const target = localMarkdown(url);
  const answers = target === null ? undefined : served.get(target);
  served.clear();
  leaveScreen();
  const navigation = (navigations += 1);
  // The page answers once it stopped loading, after the updates that found it loading.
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
    // The file was watched only from the load on, so a write since the answer read it is checked for now. The stat
    // is the one from before the read, so a write during the read counts too.
    if (target !== watched) return;
    lastStat = answer.stat;
    checkFile();
  });
}

// Keeps the answer for target, which was asked for in `navigation`.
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

// The page with its generation in a <meta> of its head, where nothing the document writes can go.
function stamped(html: string, generation: number): string {
  return html.replace("<head>", () => `<head>${generationMeta(generation)}`);
}

// Never rejects: a file that cannot be shown gets a page that says why.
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
      // Stamped too, so that the load checks the file against the stat it had: a file created meanwhile is shown.
      const generation = ++generations;
      remember(target, generation, { page: null, stat: reading.stat }, navigation);
      const { status, reason } = reading.notice;
      return htmlResponse(stamped(noticePage(target, reason, pageColors(root.info.colors)), generation), status);
    }
    case "stopped":
      // Only a render for other content stops this one, and the page that asked for it is already gone.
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

// The text of the file with the stat key it had before it was read. A stat after the read that differs tells of a
// write during it, which may have left the text cut short, so the file is read again, up to READS times in all.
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

// The render in flight for the file when it renders the same source in the same colours, such as for an image
// request for the document the page shows, and waits for diagrams if this one has to. Otherwise a new render. A render
// of other content stops the one in flight, whose content is out of date; one of the same content answers its own
// request still. A page that cannot be patched would show what its render stopped waiting for only after a reload, so
// it is rendered again, waiting for all of it, from what the first render put in the caches.
function renderingOf(target: string, source: string, colors: PageColors, waitsForDiagrams: boolean): Rendering {
  const colorsKey = JSON.stringify(colors);
  const current = rendering.get(target);
  if (current?.source === source && current.colorsKey === colorsKey) {
    if (current.waitsForDiagrams || !waitsForDiagrams) return current;
  } else current?.controller.abort();
  const controller = new AbortController();
  const waits = waitsForDiagrams ? { highlightWait: HIGHLIGHT_WAIT_MS } : FIRST_PAGE_WAITS;
  const job: Rendering = {
    source,
    colorsKey,
    waitsForDiagrams,
    controller,
    page: (async () => {
      const title = path.basename(target);
      const first = await render(source, title, colors, controller.signal, waits);
      const done = first.patchable || first.later.length === 0;
      const { later, ...parts } = done ? first : await render(source, title, colors, controller.signal);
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

// The file the path of an md: URL names, null when it names none. A root-relative path that does not exist
// is looked up in the repository of the document on screen.
function localFile(pathname: string): string | null {
  const decoded = decodePath(pathname);
  return decoded === null ? null : resolveLocal(decoded, watched ?? mainFile);
}

function isMarkdown(target: string): boolean {
  return target === mainFile || hasMarkdownExtension(target);
}

// prefers-color-scheme in the page follows the terminal instead of the operating system, so a <picture> picks the
// source for the terminal's theme.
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
