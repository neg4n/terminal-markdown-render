import path from "node:path";
import { pathToFileURL } from "node:url";

import { createRoot, makeTheme } from "@zenbu-labs/pixel";
import type { Rgba, RootOptions, TerminalColors, WebViewHandle } from "@zenbu-labs/pixel";
import { clipboard, net, shell } from "@zenbu-labs/pixel/electron";

import { tidyPaints } from "./frames";
import { History } from "./history";
import { commandFor } from "./keys";
import { LocalFiles } from "./local-files";
import { NOT_FOUND, noticePage, readFailure, servingProblem } from "./notice";
import type { Notice } from "./notice";
import { PageCalls } from "./page-calls";
import { PAGE_HEADERS } from "./page-headers";
import type { PagePort } from "./page-calls";
import { parsePageLink } from "./page-links";
import type { PageLink } from "./page-links";
import type { TtyPath } from "./pane-link";
import { Preview } from "./preview";
import { createPageRenderer } from "./render";
import type { PageColors } from "./render";
import { colorScheme } from "./scheme";
import { ScrollSync } from "./scroll-sync";
import type { PaneAuthority, Shared } from "./shared";
import { startSync } from "./sync";

export type PaneTerminal =
  | { readonly kind: "inherited" }
  | {
      readonly kind: "device";
      readonly tty: TtyPath;
      readonly env: Readonly<Record<string, string>>;
      readonly displayScale: number | null;
    };

export interface PaneSpec {
  readonly file: string;
  readonly authority: PaneAuthority;
  readonly terminal: PaneTerminal;
  // A pid that lives exactly as long as the preview: editors find the pane's socket by it.
  readonly livesWith: number;
  onClosed(code: number): void;
}

export interface Pane {
  resized(): void;
  stop(code?: number): void;
}

const CLICK_MS = 1000;
const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const SCROLL_INPUTS = new Set(["mouseWheel", "rawKeyDown", "mouseUp"]);

// Everything one preview owns is released in one place, when pixel reports its root stopped, whoever stopped it.
export function openPane(spec: PaneSpec, shared: Shared): Pane {
  const files = new LocalFiles(spec.file, () => preview.file, spec.authority);
  const render = createPageRenderer({ highlight: shared.highlighter, diagram: shared.diagrams });
  shared.warmFor(files.mainFile);

  let lastInput = 0;
  let typing = false;
  let typingAsked = 0;
  let closed = false;
  let report = spec.onClosed;
  // Undone in reverse when the root stops, so a pane that failed half way releases what it took.
  const taken: (() => void)[] = [() => shared.scheme.forget(spec.authority)];

  const resizeListeners = process.listeners("SIGWINCH");
  const root = createRoot({
    ...terminalOptions(spec.terminal),
    onKey(event) {
      const command = commandFor(event, typing);
      if (command === null) return;
      if (command.kind === "quit") root.stop();
      else history.travel(command.travel);
      return true;
    },
    onColors() {
      reportScheme();
      preview.coloursChanged();
    },
    onExit: release,
  });
  let page: PageCalls;
  let history: History;
  let scroll: ScrollSync;
  let preview: Preview;
  try {
    // pixel resizes a root with a terminal device on the process's SIGWINCH and never stops listening. A pane on another
    // process's terminal never gets that signal: its owner calls resized() instead.
    if (spec.terminal.kind === "device") {
      for (const listener of process.listeners("SIGWINCH")) {
        if (!resizeListeners.includes(listener)) process.off("SIGWINCH", listener);
      }
    }
    reportScheme();

    const editors = startSync({
      name: spec.livesWith,
      onConnect: (reply) => scroll.connected(reply),
      onPosition: (position) => scroll.editorMoved(position),
    });
    taken.push(() => editors.close());

    taken.push(
      shared.routes.add(spec.authority, (pathname) => {
        const target = files.fileAt(pathname);
        return target === null ? notice(pathname, NOT_FOUND) : serve(target);
      }),
    );

    const view = root.loadURL(files.urlOf(files.mainFile), {
      onOpenWindow: ({ url }) => (keepInPane(url) ? "navigate" : "deny"),
    });
    tidyPaints(view.webContents);
    page = new PageCalls(electronPage(view));
    history = new History(view.webContents.navigationHistory, page);
    scroll = new ScrollSync(page, editors, () => preview.realFile);
    taken.push(() => scroll.close());
    preview = new Preview({
      page,
      render,
      files,
      scroll,
      colors: () => pageColors(root.info.colors),
      hasTrail: (file) =>
        history.urls().some((url) => {
          const visited = files.markdownAt(url);
          return visited !== null && visited !== file;
        }),
      onOpened: (opened) => root.setTitle(path.basename(opened)),
    });
    taken.push(() => preview.close());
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
    // dom-ready comes a few milliseconds after the page arrives, and did-finish-load waits for its images. Electron runs
    // the scripts sent to one frame in the order they were sent, so every later call finds the page script.
    view.webContents.on("dom-ready", () => {
      page.install();
      history.paint();
      askTyping();
      preview.parsed(view.webContents.getURL());
    });
    view.webContents.on("did-finish-load", () => preview.loaded());
    view.onChange((state) => preview.wentTo(state.url));
  } catch (error) {
    // The opener hears of the failure from the throw, not as a close.
    report = () => {};
    root.stop(1);
    throw error;
  }

  return {
    resized: () => root.nudgeResize(),
    stop(code = 0) {
      if (!closed) root.stop(code);
    },
  };

  function release(code: number): void {
    if (closed) return;
    closed = true;
    try {
      for (const undo of taken.reverse()) undo();
    } finally {
      report(code);
    }
  }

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
    if (file) shell.showItemInFolder(file);
    else if (EXTERNAL_SCHEMES.has(target.protocol)) void shell.openExternal(target.href);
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

  function reportScheme(): void {
    shared.scheme.report(spec.authority, colorScheme(makeTheme(root.info.colors).bg));
  }
}

function electronPage(view: WebViewHandle): PagePort {
  return {
    // webContents.executeJavaScript holds a call until the page and its images have loaded, so calls go to the main
    // frame, which runs them at once.
    run: (script) => view.webContents.mainFrame.executeJavaScript(script),
    reload: () => view.reload(),
    isLoading: () => view.webContents.isLoading(),
    onDocumentStarted(listener) {
      view.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
        if (isMainFrame && !isSameDocument) listener();
      });
    },
    onDocumentParsed(listener) {
      view.webContents.on("dom-ready", listener);
    },
  };
}

function terminalOptions(terminal: PaneTerminal): Pick<RootOptions, "tty" | "sessionEnv"> {
  switch (terminal.kind) {
    case "inherited":
      return {};
    case "device": {
      const { tty, env, displayScale } = terminal;
      return {
        tty,
        sessionEnv: displayScale === null ? { ...env } : { ...env, PIXEL_DISPLAY_SCALE: String(displayScale) },
      };
    }
  }
}

function htmlResponse(html: string, status: number): Response {
  return new Response(html, { status, headers: PAGE_HEADERS });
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
