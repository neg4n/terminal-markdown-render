// The engine's entry: the native runtime evaluates the bundle of this file (native/gen/engine.js) in its hidden engine
// view. It takes the place of app.ts, pane.ts and shared.ts: it wires the same classes to the runtime's page view,
// worker views, files and editor socket through the one port in native.ts. Logic stays in those classes.
import path from "node:path";

import { LOCAL } from "../authority";
import { createDiagrams } from "../diagrams";
import { createHighlighter } from "../highlight";
import { History } from "../history";
import type { Entries } from "../history";
import { BINDINGS, commandFor } from "../keys";
import { LocalFiles } from "../local-files";
import { logLine } from "../log";
import { NOT_FOUND, noticePage, servingProblem } from "../notice";
import type { Notice } from "../notice";
import { PageCalls } from "../page-calls";
import type { PagePort } from "../page-calls";
import { PAGE_HEADERS } from "../page-headers";
import { parsePageLink } from "../page-links";
import type { PageLink } from "../page-links";
import { Preview } from "../preview";
import { createPageRenderer } from "../render";
import { colorScheme } from "../scheme";
import { ScrollSync } from "../scroll-sync";
import { startSync } from "../sync";
import { startWindowsFor } from "../warm";
import { chordTable } from "./chords";
import { dumpHtml } from "./dump";
import { setHostEnv } from "./host-env";
import { native } from "./native";
import type { Native } from "./native";
import type { Boot, Calls, TerminalColors } from "./protocol";
import { pageColors, themeOf } from "./theme";
import { workerWindow } from "./worker-windows";

const CLICK_MS = 1000;
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);

addEventListener("error", (event) => logLine(`engine error: ${event.message}`));
addEventListener("unhandledrejection", (event) => logLine(`engine error: ${describe(event.reason)}`));

void start().catch(async (error: unknown) => {
  logLine(`the engine could not start: ${describe(error)}`);
  await native().call("quit", 1);
});

async function start(): Promise<void> {
  const port = native();
  const boot = await port.call("ready");
  setHostEnv(boot);
  switch (boot.mode) {
    case "dump":
      return dump(port, boot);
    case "preview":
      return openPreview(port, boot);
  }
}

async function dump(port: Native, boot: Boot): Promise<void> {
  const dumped = await dumpHtml(boot.file);
  await port.call("dump.write", dumped.html);
  await port.call("quit", dumped.kind === "page" ? 0 : 1);
}

// Registers every listener before it returns, in the same task as the ready answer: the runtime holds the page's first
// request until then and sends it right after.
function openPreview(port: Native, boot: Boot): void {
  let colors: TerminalColors = boot.colors;
  let lastInput = 0;
  let typingAsked = 0;
  // The URL the page view shows, so a link to a fragment of it is told from one to another document.
  let shownUrl: string | null = null;

  const tell = <K extends keyof Calls>(op: K, ...args: Parameters<Calls[K]>): void => {
    port.call(op, ...args).catch((error: unknown) => logLine(`${op} failed: ${describe(error)}`));
  };

  const files = new LocalFiles(boot.file, () => preview.file, LOCAL);
  const highlighter = createHighlighter(workerWindow(native, "lexer"));
  const diagrams = createDiagrams(workerWindow(native, "mermaid"));
  void startWindowsFor(files.mainFile, highlighter, diagrams).catch(() => {});
  const render = createPageRenderer({ highlight: highlighter, diagram: diagrams });
  const page = new PageCalls(pagePort(port));
  const history = new History(historyEntries(port), page);
  const editors = startSync({
    name: boot.pid,
    onConnect: (reply) => scroll.connected(reply),
    onPosition: (position) => scroll.editorMoved(position),
  });
  const scroll = new ScrollSync(page, editors, () => preview.realFile);
  const preview: Preview = new Preview({
    page,
    render,
    files,
    scroll,
    colors: () => pageColors(colors),
    hasTrail: (file) =>
      history.urls().some((url) => {
        const visited = files.markdownAt(url);
        return visited !== null && visited !== file;
      }),
    onOpened: (opened) => tell("title.set", path.basename(opened)),
  });

  port.on("serve", ({ task, url }) => {
    serve(task, url).catch((error: unknown) => {
      logLine(`serving ${url} failed: ${describe(error)}`);
      tell("serve.stopped", task);
    });
  });
  port.on("nav.asked", ({ nav, url }) => {
    const allow = keepInPane(url);
    // Electron's will-navigate, which pane.ts follows, comes for another document only, not for a fragment.
    if (allow && !isFragmentOfShown(url)) preview.leaving();
    tell("nav.decide", nav, allow);
  });
  port.on("nav.committed", ({ url }) => {
    shownUrl = url;
    preview.wentTo(url);
  });
  port.on("nav.inPage", ({ url }) => {
    shownUrl = url;
    page.closeOutline();
    history.paint();
    askTyping();
    scroll.userScrolled();
    preview.wentTo(url);
  });
  port.on("page.ready", ({ url }) => {
    shownUrl = url;
    history.paint();
    askTyping();
    preview.parsed(url);
  });
  port.on("page.loaded", () => preview.loaded());
  port.on("page.restored", ({ url }) => {
    shownUrl = url;
    preview.restored();
  });
  port.on("command", ({ command }) => history.travel({ kind: command }));
  port.on("colors", (next) => {
    colors = next;
    reportScheme();
    preview.coloursChanged();
  });
  port.on("input", ({ kind }) => {
    if (kind === "mouseUp" || kind === "rawKeyDown") {
      lastInput = Date.now();
      askTyping();
    }
    scroll.userScrolled();
  });

  tell("keys.table", chordTable(BINDINGS, commandFor));
  reportScheme();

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
    const local = files.owns(url);
    const file = local ? files.fileAt(target.pathname) : null;
    if (local && files.isMarkdown(file ?? target.pathname)) return true;
    if (!clickedJustNow()) return false;
    if (file) tell("open.reveal", file);
    else if (EXTERNAL_SCHEMES.has(target.protocol)) tell("open.external", target.href);
    return false;
  }

  function isFragmentOfShown(url: string): boolean {
    if (shownUrl === null || !URL.canParse(url) || !URL.canParse(shownUrl)) return false;
    const next = new URL(url);
    const shown = new URL(shownUrl);
    if (next.hash === "" && !url.endsWith("#")) return false;
    next.hash = "";
    shown.hash = "";
    return next.href === shown.href;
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
      if (asked === typingAsked) tell("keys.typing", answer);
    });
  }

  function clickedJustNow(): boolean {
    return Date.now() - lastInput <= CLICK_MS;
  }

  async function copyBlock(block: number): Promise<void> {
    const text = await page.copiedText(block);
    if (text !== null) tell("clipboard.write", text);
  }

  async function serve(task: number, url: string): Promise<void> {
    if (!files.owns(url)) return port.call("serve.html", task, 404, PAGE_HEADERS, "");
    const { pathname } = new URL(url);
    const target = files.fileAt(pathname);
    if (target === null) return notice(task, pathname, NOT_FOUND);
    if (!files.isMarkdown(target)) return serveFile(task, target);
    const served = await preview.serve(target);
    if (served.kind === "stopped") return port.call("serve.html", task, 503, PAGE_HEADERS, "");
    return port.call("serve.html", task, served.status, PAGE_HEADERS, served.html);
  }

  async function serveFile(task: number, target: string): Promise<void> {
    const problem = await servingProblem(target, Infinity);
    if (problem) return notice(task, target, problem);
    return port.call("serve.file", task, target);
  }

  function notice(task: number, target: string, { status, reason }: Notice): Promise<void> {
    return port.call("serve.html", task, status, PAGE_HEADERS, noticePage(target, reason, pageColors(colors)));
  }

  function reportScheme(): void {
    tell("scheme.set", colorScheme(themeOf(colors).bg));
  }
}

// A navigation is in flight from its start until the page loads or the navigation fails. The runtime starts loading
// the first page before the engine runs, so the engine starts with one in flight.
function pagePort(port: Native): PagePort {
  let loading = true;
  port.on("nav.started", () => {
    loading = true;
  });
  port.on("page.loaded", () => {
    loading = false;
  });
  port.on("nav.failed", () => {
    loading = false;
  });
  return {
    run: (script) => port.call("page.eval", script),
    reload() {
      port.call("page.reload").catch((error: unknown) => logLine(`page.reload failed: ${describe(error)}`));
    },
    isLoading: () => loading,
    onDocumentStarted(listener) {
      port.on("nav.started", listener);
    },
    onDocumentParsed(listener) {
      port.on("page.ready", listener);
    },
  };
}

// The page view's back/forward list. history.get counts a traversal still loading as active, as Entries asks.
function historyEntries(port: Native): Entries {
  return {
    getActiveIndex: () => port.sync("history.get").active,
    length: () => port.sync("history.get").urls.length,
    getAllEntries: () => port.sync("history.get").urls.map((url) => ({ url })),
    goToIndex(index) {
      port.call("page.goTo", index).catch((error: unknown) => logLine(`page.goTo failed: ${describe(error)}`));
    },
  };
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}
