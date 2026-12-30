# Native tmdr: a small Blood runtime, the tested TypeScript as the engine

This is the design for the native rewrite on the `experimental/blood-webview` branch. Two candidate designs were written independently and scored by a separate judge against one rubric (parity, speed, feasibility in Blood 0.0.23, boundaries, verification, simplicity). This one scored 23 against 18 and is the base. The other candidate kept the preview coordinator in Blood; four of its ideas are folded in here and listed in "Changes from the base candidate" below.

**What is built.** This document is the design, written before the code. Units 0 to 9 of section 11 are built, the pty harness of unit 10 without the `TMDR_DEBUG_SOCKET` channel, and part of unit 12. The band presenter (section 6.2, unit 11) and strip snapshots for scrolls are built (`bands.blood`, `frames.blood`), as are rows taken ahead of a scroll (`ahead.blood`, section 6.5), in the form section 6.2 describes, which differs from the plan. The watch rectangles of section 6.1 are planned and not written. Section 4 is the type sketch of the design, not the code, and the module map of section 3 differs from the files: there is no `kitty.blood` or `bridge_gen.blood`, and the Kitty commands are in `term.blood` and `present.blood`. `packages/tmdr-native/README.md` lists what is not done.

## Changes from the base candidate

1. **Every view sits in a window that claims to be key, visible and not occluded**, the engine and worker views too, not only the page view. In a plain never-shown window chained timers drop to one per second after about ten calls (await-chained `setTimeout(5)` ran `5 6 5 6 5 6 5 5 6 5 100 1000` ms), which would stall the settle loop in `watched-file.ts`. With the window subclass the same chain stays at 5 to 9 ms.
2. **Hover goes through the public `-[WKWebView otherMouseDragged:]`** with no button down. It sets `:hover`, fires `mousemove` with `buttons == 0` and starts no selection. `_simulateMouseMove:` stays as a fallback behind `respondsToSelector:`.
3. **The build order is flat first.** The engine, the bridge and a `tmdr --dump-html <file>` check that must equal Node's output byte for byte come before any terminal work. Then the terminal session and a presenter that sends whole frames, and only then the band presenter. The dump check proves that the WebKit JavaScript environment, the `node:*` shims and the small source edits change nothing.
4. **Scrolling into new rows can later use a strip snapshot**: `scrollTo` followed at once by a snapshot of only the revealed rows costs 0.61 ms for a 900x40 pt strip, and the strip equals the full frame's rows. The band presenter adopts it if the full-snapshot wheel tick (6 to 9 ms) proves too slow.
5. **The e2e suite needs a native harness.** The existing `preview` fixture drives Electron through `@e2e-dev/electron` and asserts through the accessibility tree, so those tests do not run against this binary. The native harness runs the binary in a pty with the existing fake terminal and adds a debug channel (`TMDR_DEBUG_SOCKET`) that evaluates a script in the page view, so tests can query the page.

The rest of this document is the base candidate as written, with the build plan in section 11 replaced.

One binary, `tmdr`. Blood owns everything that touches the operating system and the terminal: the tty, input decoding, the Kitty presenter, the WebKit views, file watches, the sync socket, signals, the clipboard. The TypeScript that decides what tmdr does (`preview.ts`, `page-renders.ts`, `plan.ts`, `history.ts`, `keys.ts`, `scroll-sync.ts`, `watched-file.ts`, the whole render pipeline) is bundled once at build time and runs in a hidden engine `WKWebView`. It reaches the runtime through one port, `native`, with three verbs: `call` (async), `sync` (blocking) and `on` (events).

The engine never sits on a hot path. A wheel tick, a pointer move and a frame go Blood → page view → Blood → terminal and never enter the engine.

```
                 ┌──────────────────────── tmdr (one process, one thread) ────────────────────────┐
 terminal  ⇄ tty │ term.blood ── Input ──► loop.blood ──► web.blood ══ web.h ══► wk.m (AppKit/WebKit) │
                 │      ▲                    │  ▲             ▲                                    │
                 │      └── kitty/present ◄──┘  └─ bridge.blood (Call / Tell) ─┐                   │
                 └───────────────────────────────────────────────────────────────┼─────────────────┘
        WebContent processes (system WebKit)                                     │
        ┌── page view ──────────┐   ┌── engine view (hidden) ────────────────┐   │
        │ md://local/<file>     │   │ tmdr://engine/  engine.js (bundled TS) │◄──┘ native.call / sync / on
        │ CSP script-src 'none' │   │ Preview, History, ScrollSync, render   │
        │ page.js in an         │   └────────────────────────────────────────┘
        │ isolated world        │   ┌── worker views (lazy) ──┐
        └───────────────────────┘   │ lexer (WebGPU), mermaid │
                                    └─────────────────────────┘
```

## 1. Evidence this design rests on

Probes run for this design are in `experimental/probes/` (`bridge.m`, `vis.m`, `scroll.m`, `hover.m`, `hover2.m`, `bar.m`, `jsc.m`). Apple M5, macOS 26.6, one run each on a busy machine: rough numbers.

| Question | Result |
|---|---|
| Blocking call from the engine page to the host (`prompt()` answered by `WKUIDelegate`) | Works in a hidden view. 1000 calls in 37 ms (37 µs each). 1 MiB there and back: 1 ms |
| Async call with a reply (`WKScriptMessageHandlerWithReply`) | 1000 awaited calls in 53 ms. 1 MiB there and back: 1 ms |
| Host → engine `callAsyncJavaScript` | under 0.73 ms each (the probe polls every 0.5 ms, so this is an upper bound) |
| Engine page loaded with an https base URL | 123 ms, `isSecureContext` true, `navigator.gpu` present |
| Timers in the hidden engine view | `setTimeout(5)` takes 5–6 ms at start and after 75 s idle |
| `md://` scheme handler, CSP `script-src 'none'`, user script in an isolated world at document end | Page script blocked, isolated script runs and its message arrives 0.1 ms after commit |
| Fragment navigation, same-document traversal | No commit event. KVO on `URL` fires; `hashchange` reaches the isolated world |
| Back to an earlier document | **The scheme handler is not called.** `pageshow` has `persisted=true`: the page cache restores it, `Cache-Control: no-store` or not |
| `reload` | Scheme handler called; WebKit restores the scroll offset |
| Never-shown window, page view | `document.hidden` is true. `requestAnimationFrame` never fires and a CSS transition never finishes. Timers, scroll events and snapshots work |
| Window subclass that also answers `isVisible` YES and `occlusionState` visible | `document.hidden` false. rAF fires, a 100 ms transition ends after 116 ms, the snapshot shows its end state. Same after 75 s idle |
| `scrollBy` in the isolated world, then a snapshot at once | The snapshot shows the new position. Call returns in about 1 ms |
| `scrollWheel:` then a snapshot at once | The snapshot shows the **old** position. The scroll event arrives 0.4–0.8 ms later (once 8.9 ms); a snapshot after it is right |
| Hover through public `mouseMoved:` / `mouseEntered:`, with and without a `visibleRect` override | No `mousemove`, no `:hover`. Only the testing SPI `_simulateMouseMove:` works |
| Root scrollbar in a snapshot (overlay scrollbars, the system default) | Not painted: a scroll is a pure shift of pixels |
| Embedding files in the binary with `.incbin` in a C source listed in `c_sources` | Builds and reads back (a spike outside the repository; `shim/assets.c` does it now) |
| The Blood type sketch in section 4 | `blood check` passed on it (a spike outside the repository, not kept) |
| Web globals in a bare `JSContext` (`jsc.m`) | `URL`, `TextDecoder`, `AbortController`, `EventTarget`, `setTimeout`, `queueMicrotask`, `atob`, `performance` are all undefined |

From the grounding map: snapshot of 1800×1656 px 4–6 ms; Kitty `t=s` 12 ms per 11.9 MB frame; `src/render.ts` runs unchanged in a hidden `WKWebView` (27 ms cold, 6–8 ms warm); Rex accepts `a=p` with a source rectangle and re-placement of the same placement id.

## 2. Usage

### What the user runs

```sh
tmdr README.md                         # preview in this pane
tmdr README.md --split right --size 0.4
tmdr --skill                           # prints the agent guidelines
terminal-markdown-render README.md     # the long name is the same binary
```

Same flags, same messages on stderr (`terminal-markdown-render: <msg>`, exit 1), same keys, same exit codes (0, 1, 129, 130, 143), same socket for editors (`$XDG_STATE_HOME/terminal-markdown-render/<pid>.sock`, where pid is now the one `tmdr` process). No `node`, no Electron download, no profile directory. Environment: `PIXEL_DISPLAY_SCALE` is still honoured; `TMDR_BANDS=1` forces whole-frame uploads; `TMDR_INSPECT=1` makes the views inspectable from Safari.

### Call site 1: the loop (Blood, `loop.blood`)

The whole runtime is this loop. Nothing calls back into Blood; the shim queues events and Blood drains them.

```blood
pub fn run(file: str, mut term: Terminal) -> u8 needs { Web, Plat, std.sys.Host } {
    let app = App.start(file, mut term)          // opens the engine and page views, sends the terminal queries
    loop {
        wait_for_events(app.deadline())          // web_wait: the one place the process sleeps (run loop + tty + sockets + signals)
        app.drain_terminal(mut term)             // Input → page view, key table, resize, colours, image acks
        app.drain_web()                          // WebEvent → bridge calls, scheme tasks, page messages
        app.tick()                               // timers: file poll, owner alive, idle flatten
        app.frame(mut term)                      // pacer → snapshot → presenter → one synchronized write
        app.flush_engine()                       // every Tell of this turn in one web_post
        if app.exit is .Some(code) { return app.stop(mut term, code) }
    }
}
```

### Call site 2: the engine entry (TypeScript, `src/engine/main.ts`)

This file replaces `app.ts`, `pane.ts` and `shared.ts`. The classes it wires are the existing ones, unchanged.

```ts
import { native } from "./native";

const boot = await native.call("ready");                 // { file, pid, colors }
let colors = boot.colors;
const files = new LocalFiles(boot.file, () => preview.file, LOCAL);
const render = createPageRenderer({ highlight: createHighlighter(), diagram: createDiagrams() });
const page = new PageCalls(pagePort);                    // pagePort.eval = (script) => native.call("page.eval", script)
const history = new History(entries, page);              // entries reads native.sync("history.get")
const editors = startSync({ name: boot.pid, onConnect: (r) => scroll.connected(r), onPosition: (p) => scroll.editorMoved(p) });
const scroll = new ScrollSync(page, editors, () => preview.realFile);
const preview = new Preview({ page, render, files, scroll, colors: () => pageColors(colors), hasTrail,
  onOpened: (file) => void native.call("title.set", path.basename(file)) });

void native.call("keys.table", chordTable(BINDINGS, commandFor));   // every chord commandFor answers, as data
native.on("serve", ({ task, url }) => serve(task, url));            // md:// request → html, or a file to stream
native.on("nav.asked", ({ nav, url }) => native.call("nav.decide", nav, keepInPane(url)));
native.on("page.ready", ({ url }) => { history.paint(); askTyping(); preview.parsed(url); });
native.on("page.loaded", () => preview.loaded());
native.on("page.restored", () => preview.restored());               // page cache: serve it again
native.on("nav.committed", ({ url }) => preview.wentTo(url));
native.on("command", (command) => history.travel(command.travel));
native.on("colors", (next) => { colors = next; reportScheme(); preview.coloursChanged(); });
native.on("input", ({ kind }) => { /* lastInput, askTyping, scroll.userScrolled: as pane.ts today */ });
```

### Call site 3: existing code that does not change

`watched-file.ts`, `paths.ts`, `notice.ts`, `local-files.ts` keep their `import fs from "node:fs"`. The bundler aliases `node:fs`, `node:path`, `node:url` to modules written over `native`, so this line from `paths.ts` runs as it is, and costs one 37 µs blocking call:

```ts
if (fs.existsSync(path.join(current, ".git"))) return current;      // → native.sync("fs.exists", path)
```

Under vitest the same files import the real Node modules, so the unit tests keep testing the code that ships.

## 3. Module map

### Blood package `native/` (name `tmdr`)

| File | Owns | Public surface |
|---|---|---|
| `main.blood` | entry, exit status, the stderr prefix | `main() -> u8` |
| `cli.blood` | arguments, usage text, `--skill`, file check, placement (pure) | `parse(args) -> Command fails { UsageError }` |
| `split.blood` | opening a pane: detect, the caller's tty, Rex, tmux, WezTerm; `split_cli.blood` kitty, cmux, herdr, tty7, supacode, thurm; `split_script.blood` iTerm2 and Ghostty through osascript, with pixel's own scripts | `open_pane(env, command, direction, size) fails { CannotSplit }` |
| `term.blood` | raw mode, enter and reset bytes, probe, decoding, size, colours | `Terminal.enter/probe/read/write/leave` |
| `kitty.blood` | Kitty command bytes, the three media (shm, file, inline zlib) | `upload`, `place`, `delete_*`, `ack_query` |
| `present.blood` | which pixels the terminal shows: the band list, the row diff, flattening | `Presenter.back/commit/patch/busy/acked/resize` |
| `web.blood` | the only user of `web.h`: typed views and `WebEvent` | `View`, `next_web_event`, thin typed wrappers |
| `bridge.blood` | the engine protocol: `Call` in, `Tell` out, the answer to each call | `answer(mut app, call) -> Reply`, `encode_tells` |
| `bridge_gen.blood` | generated from `src/engine/protocol.ts`: `Call`, `Tell`, `parse_call` | (generated) |
| `hostfs.blood` | stat, exists, realpath, readdir, unlink, mkdir; directory and file watches | `Watches.add_dir/add_file/remove/changed` |
| `syncsock.blood` | the editors' Unix socket: accept, line framing, the 64-client, 64 KiB and 1 MiB limits | `SyncSocket.listen/send/ready/close` |
| `keys.blood` | the chord table the engine sent, and the `typing` flag | `KeyTable.verdict` |
| `loop.blood` | `App`, the loop, routing, the pacer | `run` |
| `shim/web.h`, `shim/macos/wk.m` | the web engine: views, scheme tasks, scripts, input, snapshots, the run loop | section 3.1 |
| `shim/plat.h`, `shim/macos/mac.m` | clipboard, open URL, reveal, display scale, shm, path and signal watches, crash reset | section 3.1 |
| `shim/assets.c` | `.incbin` of `gen/*` | `asset_len`, `asset_copy` |

Call chains stay short: an input event is `term.blood → loop.blood → web.blood`; a frame is `loop.blood → web.blood → present.blood → kitty.blood`; an engine call is `web.blood → bridge.blood → (hostfs | syncsock | web | term)`.

### 3.1 The shim's C API

`web.h` names no Apple type. `shim/linux/wpe.c` implements the same header for Linux. All strings are `(ptr, len)` UTF-8.

```c
// ---- run loop: the one blocking call ----
int32_t  web_start(void);                                   // NSApplication, activation policy Prohibited
uint32_t web_wait(uint32_t timeout_ms);                     // runs the run loop until an event is queued or the time is up
int32_t  web_watch_fd(int32_t fd, uint32_t token);          // readable fd → FdReady{token}; re-armed on every web_wait
void     web_unwatch_fd(int32_t fd);
int32_t  web_next_event(WebEventHead *head, uint8_t *payload, size_t cap);   // 1 event, 0 none, <0 = -(bytes needed)

// ---- views ----
uint32_t web_open(uint32_t role, const WebGeometry *g, const uint8_t *scheme, size_t, const uint8_t *user_script, size_t);
void     web_close(uint32_t view);
void     web_resize(uint32_t view, const WebGeometry *g);
void     web_set_dark(uint32_t view, uint32_t dark);        // prefers-color-scheme
void     web_load_url(uint32_t view, const uint8_t *url, size_t);
void     web_load_html(uint32_t view, const uint8_t *html, size_t, const uint8_t *base_url, size_t);
void     web_reload(uint32_t view);
int32_t  web_go_to(uint32_t view, uint32_t index);          // back/forward list entry; remembers it as pending
int64_t  web_history(uint32_t view, uint8_t *out, size_t cap);   // {"active":n,"urls":[…]}; active counts a pending traversal

// ---- scripts and messages ----
void     web_eval(uint32_t view, uint32_t isolated, const uint8_t *script, size_t, uint64_t request);  // → Evaluated
void     web_post(uint32_t view, const uint8_t *events_json, size_t);     // engine: __tmdr.dispatch([...])
void     web_reply(uint64_t call, uint32_t ok, const uint8_t *json, size_t);   // answers Call, async or blocking

// ---- scheme tasks and navigation ----
void     web_respond(uint64_t task, uint32_t status, const uint8_t *headers, size_t, const uint8_t *body, size_t);
void     web_respond_file(uint64_t task, const uint8_t *path, size_t);    // streams from disk, MIME by extension
void     web_decide(uint64_t nav, uint32_t allow);

// ---- input (CSS pixels, top-left origin) ----
void     web_pointer(uint32_t view, const WebPointer *p);   // move, down, up, drag; click count from the caller
void     web_key(uint32_t view, const WebKey *k, const uint8_t *text, size_t);   // neutral key code → NSEvent keyDown/keyUp
void     web_insert_text(uint32_t view, const uint8_t *text, size_t);           // paste

// ---- frames ----
int32_t  web_snapshot(uint32_t view, const WebRect *css_rect, uint8_t *rgba, size_t cap, WebFrameInfo *out);  // blocks 1–6 ms
int32_t  web_peek(uint32_t view, …);                        // script, snapshot, script in one go, without blocking → Peeked
int32_t  web_peek_take(uint64_t request, …);                // the row hashes of a finished peek; its pixels are in shared memory
void     web_peek_stop(void);
```

`plat.h`:

```c
int32_t plat_clipboard_write(const uint8_t *text, size_t);          // <0: not available → Blood writes OSC 52
int32_t plat_open_url(const uint8_t *url, size_t);
int32_t plat_reveal(const uint8_t *path, size_t);
double  plat_display_scale(int32_t pid);                             // the display under the terminal window of pid's ancestors
int32_t plat_shm_put(const uint8_t *name, size_t, const uint8_t *data, size_t);
int32_t plat_watch_path(const uint8_t *path, size_t, uint32_t token);   // vnode events → PathChanged{token}
void    plat_unwatch_path(uint32_t token);
int32_t plat_watch_signal(int32_t signo, uint32_t token);            // TERM, HUP, INT, WINCH → FdReady{token}
void    plat_crash_reset(int32_t tty_fd, const uint8_t *reset, size_t);   // SEGV/BUS/ABRT/ILL: write reset bytes, restore termios, re-raise
```

What `wk.m` hides: the window subclass that answers `isKeyWindow`, `isVisible` and `occlusionState` for the page view; `NSEvent` synthesis and the key code table; `_simulateMouseMove:` behind `respondsToSelector:`; KVO on `URL` to report same-document navigation; `WKUserScript` in a named `WKContentWorld`; `prompt()` as the blocking channel; snapshot scale through `snapshotWidth`; the event ring; `webViewWebContentProcessDidTerminate:`.

Views by role:

| Role | Window | Loaded from | Script channel |
|---|---|---|---|
| Page | always key, claims visible | `md://local/<abs path>` through the scheme handler | `page.js` user script, isolated world; message handler `tmdr` in that world only |
| Engine | plain, never shown | `tmdr://engine/index.html` (embedded assets, and `tmdr://engine/fs?path=…` for file bytes) | handler with reply `call` (async), `prompt()` (blocking), `web_post` (events) |
| Worker | plain, never shown | `load_html` with base `https://<kind>.tmdr.invalid/` (secure context for WebGPU), then the embedded script is evaluated | `web_eval` only |

### 3.2 The JavaScript side

New files, all under `src/engine/`:

| File | What it is |
|---|---|
| `protocol.ts` | The one list of calls, blocking calls and events with their argument and result types. `scripts/gen-bridge.mjs` writes `packages/tmdr-native/bridge_gen.blood` from it; CI fails when the generated file is stale |
| `native.ts` | The port. The only module that touches `window.webkit` or `prompt` |
| `main.ts` | Call site 2 |
| `node-fs.ts`, `node-path.ts`, `node-url.ts` | What `node:fs`, `node:path`, `node:url` resolve to in the bundle |
| `ports.ts` | `pagePort` (for `PageCalls`), `entries` (for `History`), `workerViews` (for `hidden-window.ts`), `net` (for `sync.ts`) |
| `chords.ts` | `chordTable(BINDINGS, commandFor)`: calls the real `commandFor` for every binding key × modifier set × event kind × typing, and returns the chords it answers |
| `theme.ts` | `pageColors(terminalColors)`: pixel's `makeTheme` rewritten |
| `page-native.ts` | `pageNative()`: the page-side additions, stringified into `page.js` beside `pageApi` |

```ts
// native.ts
export interface Native {
  call<K extends keyof Calls>(op: K, ...args: Parameters<Calls[K]>): Promise<Awaited<ReturnType<Calls[K]>>>;
  sync<K extends keyof SyncCalls>(op: K, ...args: Parameters<SyncCalls[K]>): ReturnType<SyncCalls[K]>;
  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void;
  readFile(path: string): Promise<Uint8Array>;      // fetch("tmdr://engine/fs?path=…"): bytes, no JSON, no base64
}

// protocol.ts (the source of truth; abridged)
export interface Calls {
  "ready"(): Boot;
  "fs.stat"(path: string): StatResult;
  "fs.watchDir"(id: number, path: string): void;      "fs.watchFile"(id: number, path: string): void;   "fs.unwatch"(id: number): void;
  "page.eval"(script: string): unknown;               // script travels as a blob, not inside the JSON head
  "page.load"(url: string): void;                     "page.reload"(): void;                            "page.goTo"(index: number): void;
  "nav.decide"(nav: number, allow: boolean): void;
  "serve.html"(task: number, status: number, headers: Record<string, string>, html: string): void;
  "serve.file"(task: number, path: string): void;     "serve.stopped"(task: number): void;
  "worker.open"(id: number, kind: "lexer" | "mermaid"): void;   // resolves when the worker page is ready
  "worker.eval"(id: number, script: string): unknown; "worker.close"(id: number): void;
  "sync.listen"(path: string): boolean;               "sync.send"(client: number | null, line: string): void;
  "keys.table"(chords: Chord[]): void;                "keys.typing"(typing: boolean): void;
  "scheme.set"(scheme: ColorScheme): void;            "title.set"(title: string): void;
  "clipboard.write"(text: string): void;              "open.external"(url: string): void;               "open.reveal"(path: string): void;
  "log"(line: string): void;                          "quit"(code: number): void;
}
export interface SyncCalls {
  "fs.exists"(path: string): boolean;                 "fs.statSync"(path: string): StatResult;          "fs.realpath"(path: string): string | null;
  "fs.readdir"(path: string): string[];               "fs.mkdir"(path: string, mode: number): void;     "fs.unlink"(path: string): void;
  "history.get"(): { active: number; urls: string[] };
  "proc.alive"(pid: number): boolean;                 "env.get"(name: string): string | null;
}
export interface Events {
  "serve": { task: number; url: string };
  "nav.asked": { nav: number; url: string; kind: "link" | "backForward" | "reload" | "other"; newWindow: boolean };
  "nav.started": {};  "nav.committed": { url: string };  "nav.inPage": { url: string };
  "page.ready": { url: string };  "page.loaded": {};  "page.restored": { url: string };
  "command": Command;  "input": { kind: "mouseUp" | "rawKeyDown" | "mouseWheel" };  "colors": TerminalColors;
  "fs.changed": { id: number };  "sync.connected": { client: number };  "sync.line": { client: number; line: string };
  "worker.gone": { id: number };
}
```

`page.js` (the user script of the page view) is `INSTALL` from `page-script.ts`, so `pageApi` is installed by WebKit at document end before any call can arrive, plus `pageNative`:

```ts
interface PageNative {
  wheel(x: number, y: number, dx: number, dy: number): Dirt;   // scrolls what a wheel at (x, y) would scroll, with chaining
  pointer(x: number, y: number): string;                       // the CSS cursor under the point: "pointer" | "text" | "default"
  selection(): string;                                         // for cmd+c
}
interface Dirt { sx: number; sy: number; watch: Rect[] }        // root scroll offset; regions to poll (animated images in view, a focused field)
// It also posts, to the `tmdr` handler of its world:
//   {t:"ready", url}           at document end
//   {t:"dirt", ...Dirt}        on scroll (capture), mutation, mouseover/out, focusin/out, input, toggle, load/error (capture),
//                              selectionchange, transition*/animation* events, hashchange
//   {t:"restored", url}        on pageshow with persisted = true
// and keeps the outline's current section marked with an IntersectionObserver (WebKit has no :target-current).
```

TypeScript files by fate:

| Fate | Files |
|---|---|
| Unchanged | `preview.ts` (one added method, `restored()`), `page-renders.ts`, `plan.ts`, `served.ts`, `coalesce.ts`, `history.ts`, `trail.ts`, `keys.ts`, `scroll-sync.ts`, `watched-file.ts`, `local-files.ts`, `paths.ts`, `notice.ts`, `page-api.ts`, `page-script.ts`, `page-links.ts`, `queue.ts`, `lru.ts`, and the render pipeline (`render.ts`, `markdown.ts`, `sanitize.ts`, `settle.ts`, `footnotes.ts`, `math.ts` minus `mathStyle`, …) |
| Small edit | `source.ts` and `diagram-image.ts` (`Buffer` → `Uint8Array` + `TextDecoder`/`btoa`), `math.ts` (`mathStyle` returns a string the bundler built from KaTeX's CSS and fonts), `page-calls.ts` (takes a `PagePort` instead of `WebViewHandle`), `hidden-window.ts` (generic over a window port instead of `BrowserWindow`), `highlight.ts` and `diagrams.ts` (their `open`/`load` use `workerViews`), `sync.ts` (socket through the `net` port; parsing stays), `stylesheet.ts` (root scrollbar hidden, `:target-current` → a class) |
| Moves to Blood | `cli.ts`, `args.ts`, `graphics-probe.ts`, `signals.ts`, `close-reason.ts`, `alive.ts`, `display-scale.ts`, `json-lines.ts` |
| Deleted | `app.ts`, `pane.ts`, `shared.ts`, `frames.ts`, `runtime.ts`, `pixel-launcher.ts`, `pane-link.ts`, `shared-preview.ts`, `share.ts`, `host*.ts` (the shared host exists to amortise Electron's start-up) |

## 4. Core types and signatures (Blood)

**Planned, not the code.** These are the declarations the design started from. `blood check` passed on a copy with stub bodies, which is not in the repository. The code that was written differs: there are no bands, `Band`, `FrameStats`, `Placer` and the row diff do not exist, and `Presenter` in `present.blood` sends whole frames. `Later` marks a body that is not written. `Web` is the extern service over `web.h`; it is private to `web.blood`, which wraps each function with typed arguments (`View`, `Rect`, `str`). The flows in section 7 name the service function (`Web.snapshot`) to stay short; callers use the wrapper.

```blood
namespace tmdr

pub struct Later { what: str }

// ------------------------------------------------------------------ geometry
@repr(C) @derive(Copy, Eq)
pub struct Rect { x: i32, y: i32, w: u32, h: u32 }

/// The pane in device pixels and the page in CSS pixels. `css = floor(px / scale)` on both axes.
@repr(C) @derive(Copy)
pub struct Geometry { css_w: u32, css_h: u32, px_w: u32, px_h: u32, cell_w: u32, cell_h: u32, scale: f64 }

// ------------------------------------------------------------------ web.blood
@repr(transparent) @derive(Copy, Eq)
pub struct View { priv raw: u32 }

@derive(Copy, Eq) pub enum Role { Page, Engine, Worker }
@derive(Copy, Eq) pub enum NavKind { Link, BackForward, Reload, Other }

priv extern service Web { ... }   // one line per web.h function, e.g.
//  fn wait(timeout_ms: u32) -> u32 = "web_wait"
//  fn snapshot(view: u32, rect: Rect, mut rgba: [u8], mut info: FrameInfo) -> i32 = "web_snapshot"

/// What the web backend reports. Parsed once here; nothing else sees the wire struct.
pub enum WebEvent {
    /// The engine asks for something and waits for `Web.reply(call, ..)`. `blob` is the large argument, unescaped.
    Call { call: u64, sync: bool, head: str, blob: Vec<u8> }
    /// The page script reports: ready, dirt, restored.
    PageSaid { json: str }
    Evaluated { request: u64, ok: bool, json: str }
    Request { view: View, task: u64, url: str }
    RequestStopped { task: u64 }
    NavAsked { nav: u64, url: str, kind: NavKind, new_window: bool }
    NavStarted
    NavCommitted { url: str }
    NavInPage { url: str }
    NavFinished
    NavFailed { url: str }
    ProcessGone { view: View }
    FdReady { token: u32 }
    PathChanged { token: u32 }
}

pub fn next_web_event(mut scratch: Vec<u8>) -> Option<WebEvent> needs { Web } fails { Later }

// ------------------------------------------------------------------ term.blood
@derive(Copy, Eq) pub enum Medium { SharedMemory, TempFile, Inline }
@derive(Copy, Eq) pub enum Placer { Pixels, Cells }          // Cells: Unicode placeholders, for tmux

pub struct Colors { fg: u32, bg: u32, palette: Vec<u32> }

pub enum Input {
    Key { code: u32, mods: u8, kind: u8, text: str }
    Pointer { kind: u8, button: u8, x_px: u32, y_px: u32, mods: u8 }
    Wheel { x_px: u32, y_px: u32, dx: i32, dy: i32, mods: u8 }
    Paste { text: str }
    Focus { gained: bool }
    Resized { geometry: Geometry }
    ColorsChanged { colors: Colors }
    ImageAck { id: u32, ok: bool }
}

pub struct Probe { medium: Medium, placer: Placer, geometry: Geometry, colors: Colors, pixel_mouse: bool }
pub enum NoTerminal { NoGraphics, NoPassthrough, NotATty }

pub struct Terminal { priv fd: i32, priv pending: std.bytes.Bytes, priv entered: bool }

/// Raw mode, the mode list, and every query in one write. Registers the reset bytes for exit and for a crash.
pub fn Terminal.enter() -> Terminal fails { NoTerminal, Later }
/// Reads replies until the DA1 sentinel or the timeout. The graphics answer must come before DA1.
pub fn Terminal.probe(mut t: Terminal, timeout_ms: u32) -> Probe fails { NoTerminal, Later }
/// Non-blocking. Decodes what is there: keys, pointer in pixels, paste, in-band resize, colour reports, Kitty replies.
pub fn Terminal.read(mut t: Terminal, mut out: Vec<Input>) fails { Later }
pub fn Terminal.write(mut t: Terminal, bytes: [u8]) fails { Later }
/// Idempotent. Writes TERMINAL_RESET byte for byte, restores termios.
pub fn Terminal.leave(mut t: Terminal)

// ------------------------------------------------------------------ present.blood
/// One horizontal slice of the pane, shown from one uploaded image. Bands never overlap and cover the pane.
@derive(Copy)
pub struct Band { image: u32, placement: u32, src_y: u32, dst_y: u32, h: u32 }

@derive(Copy, Eq) pub enum RunKind { Same, Moved, Changed }
@derive(Copy)     pub struct Run { y: u32, h: u32, kind: RunKind }

pub struct Presenter {
    priv geometry: Geometry
    priv medium: Medium
    priv placer: Placer
    priv front: Vec<u8>            // what the terminal shows now
    priv back: Vec<u8>             // where the next snapshot is drawn
    priv front_scroll_y: i64
    priv bands: Vec<Band>
    priv next_id: u32
    priv in_flight: Option<u32>    // the ack query of the last frame
    priv max_bands: u64
}

pub struct FrameStats { uploaded_bytes: u64, moved_rows: u32, changed_rows: u32, bands: u64, flattened: bool }

/// Rows of `next` classified against `prev`: unchanged, equal to the row `dy` further down, or new. Pure.
pub fn diff_rows(prev: [u8], next: [u8], stride: u64, rows: u32, dy: i32, mut out: Vec<Run>)

pub fn Presenter.new(geometry: Geometry, medium: Medium, placer: Placer) -> Presenter fails { Later }
/// The buffer the next viewport snapshot is drawn into.
pub fn Presenter.back(mut p: Presenter) -> [u8] from { p }
/// Shows the back buffer. `scroll_y` is the document offset it was taken at, in device pixels.
pub fn Presenter.commit(mut p: Presenter, scroll_y: i64, mut out: std.bytes.Bytes) -> FrameStats fails { Later }
/// Replaces the pixels of `rect` only: a polled region such as an animated image.
pub fn Presenter.patch(mut p: Presenter, rect: Rect, pixels: [u8], mut out: std.bytes.Bytes) fails { Later }
pub fn Presenter.busy(p: Presenter) -> bool
pub fn Presenter.acked(mut p: Presenter, id: u32)
pub fn Presenter.resize(mut p: Presenter, geometry: Geometry, mut out: std.bytes.Bytes)

// ------------------------------------------------------------------ bridge_gen.blood (generated)
pub enum Call {
    Ready
    FsStat { path: str },          FsExists { path: str },        FsRealpath { path: str }
    FsWatchDir { id: u32, path: str },  FsWatchFile { id: u32, path: str },  FsUnwatch { id: u32 }
    PageEval { request: u64 },     PageLoad { url: str },         PageReload,              PageGoTo { index: u32 }
    HistoryGet,                    NavDecide { nav: u64, allow: bool }
    ServeHtml { task: u64, status: u32, headers: str },           ServeFile { task: u64, path: str },  ServeStopped { task: u64 }
    WorkerOpen { id: u32, kind: str },  WorkerEval { id: u32, request: u64 },  WorkerClose { id: u32 }
    SyncListen { path: str },      SyncSend { client: u32, line: str }
    KeysTable { json: str },       KeysTyping { typing: bool }
    SchemeSet { dark: bool },      TitleSet { title: str },       ClipboardWrite
    OpenExternal { url: str },     Reveal { path: str },          Log { line: str },       Quit { code: u8 }
    // … one variant per entry of Calls and SyncCalls
}
pub struct BadCall { head: str }
pub fn parse_call(head: str) -> Call fails { BadCall }

pub enum Tell {
    Colors { colors: Colors },     Command { index: u32 },        Input { kind: str }
    Serve { task: u64, url: str }, NavAsked { nav: u64, url: str, kind: NavKind, new_window: bool }
    NavStarted,                    NavCommitted { url: str },     NavInPage { url: str }
    PageReady { url: str },        PageLoaded,                    PageRestored { url: str }
    FsChanged { id: u32 },         SyncConnected { client: u32 }, SyncLine { client: u32, line: str }
    WorkerGone { id: u32 }
}
pub fn encode_tells(tells: Vec<Tell>, mut out: std.bytes.Bytes)

// ------------------------------------------------------------------ bridge.blood
pub enum Reply { Now { ok: bool, json: str }, Pending }      // Pending: answered when an Evaluated, a worker or the probe arrives
pub fn answer(mut app: App, call: Call, blob: Vec<u8>, id: u64) -> Reply needs { Web, Plat, std.sys.Host }

// ------------------------------------------------------------------ keys.blood
@derive(Copy, Eq) pub enum Verdict { ToPage, Quit, ToEngine { command: u32 } }
pub struct KeyTable { priv chords: Map<u64, Verdict>, priv typing: bool }
/// A lookup, no policy: the engine computed every chord by calling commandFor.
pub fn KeyTable.verdict(t: KeyTable, code: u32, mods: u8, kind: u8) -> Verdict

// ------------------------------------------------------------------ loop.blood
@derive(Copy) pub enum Capture { Nothing, Viewport, Regions }

/// Decides when a snapshot is due. Dirt comes from the page script, from a wheel reply, from a resize.
pub struct Pacer { priv dirty: bool, priv trailing_at: u64, priv watch: Vec<Rect>, priv next_poll: u64, priv scroll_y: i64 }
pub fn Pacer.mark(mut p: Pacer, scroll_y: i64, watch: Vec<Rect>, now: u64)
pub fn Pacer.due(p: Pacer, now: u64, presenter_busy: bool) -> Capture
pub fn Pacer.deadline(p: Pacer, now: u64) -> u32

pub struct App {
    priv page: View
    priv engine: View
    priv workers: Map<u32, View>
    priv engine_ready: bool
    priv held: Vec<WebEvent>        // scheme tasks and nav questions that arrived before the engine was ready
    priv tells: Vec<Tell>
    priv evals: Map<u64, u64>       // page or worker request → the engine call that waits for it
    priv presenter: Presenter
    priv pacer: Pacer
    priv keys: KeyTable
    priv watches: Watches
    priv sync: SyncSocket
    priv pointer: PointerState      // last position, button, click count (500 ms, 4 px), move in flight
    priv exit: Option<u8>
}
```

State has one owner each. Blood owns the terminal, the bands, the views and every OS resource. The engine owns preview state, generations, the typing answer, scroll-sync state. WebKit owns the DOM, the scroll offset and the back/forward list. `KeyTable` and `Pacer.scroll_y` are copies replaced whole by their owner's next message, never edited locally.

## 5. One thread: the run loop and the tty

`web_wait(timeout)` is `CFRunLoopRunInMode(kCFRunLoopDefaultMode, timeout, false)`. It returns at once when the event ring is not empty. Everything that should wake the loop ends in `CFRunLoopStop`:

- WebKit delegate callbacks, completion handlers and script messages push an event and stop the loop.
- The tty, the sync listener and each client are `dispatch_source` read sources on the main queue (`web_watch_fd`). A source pushes `FdReady{token}`, suspends itself and stops the loop; `web_wait` re-arms all of them on entry, so an fd Blood did not drain fires again.
- Signals are dispatch signal sources (`plat_watch_signal`): TERM, HUP, INT, WINCH.
- File watches are dispatch vnode sources (`plat_watch_path`).

Blood keeps its deadlines (pacer poll, trailing capture, 100 ms file poll, 1 s owner check, idle flatten) and passes the nearest as the timeout. `web_snapshot` runs the same loop nested until its completion handler fires; events that arrive meanwhile queue and are handled next turn.

No Blood code runs inside a callback and there is no second thread, so no state is shared.

## 6. Frame transport

### 6.1 Capture

The page view is the size of the pane (`css_w × css_h`), not taller. `position: sticky` (the header), popovers and anchor positioning then behave as in a browser, and fragment jumps, `scroll-padding-top` and `topLine()` need no translation. A frame is `takeSnapshot` of the view drawn into `Presenter.back()`; `snapshotWidth = px_w / deviceScale` makes the bitmap exactly `px_w` wide whatever the scale of the display the hidden window believes it is on.

There is no paint event in WKWebView, so the page says when it changed. `page.js` posts `dirt` (section 3.2). The pacer takes a snapshot when:

1. dirt is marked and the presenter is not waiting for the terminal's ack (new dirt during a frame merges; the latest scroll offset wins);
2. 100 ms after the last dirt, once: catches paints that follow no event (image decode, font swap);
3. (planned, not written: `page.js` sends no watch rectangles) a watch rectangle is due: regions the page listed in `Dirt.watch` are snapshotted alone (1.3 ms for 200×40 pt) every 100 ms and compared with the front buffer; a region that differs is patched and polled every 33 ms while it keeps changing; one that is the same ten times in a row is dropped until the next dirt. This is how an animated GIF, a video and the caret of the outline filter reach the terminal.

### 6.2 Present: bands

**What is built** (`bands.blood` is the model, `frames.blood` the driver, `present.blood` writes the commands). It differs from the plan below in these ways:

- A scroll of the root scroller is not found by comparing rows. The page says what changed with each dirt message (`kind`: `scroll`, `rows` or `change`) and where the pinned header ends (`pin`). When only the root scroller moved, the frame is made without a whole snapshot. Every image keeps which document rows its rows show, so the bands move to the new offset. Rows that no image holds come from a strip snapshot (`WKSnapshotConfiguration.rect`) of only those rows, about 1 ms for 80 device rows. Images that no band shows stay in the terminal, up to four panes of bytes, so scrolling back over them uploads nothing.
- Most scrolls need no snapshot at all, because the rows around the screen are taken ahead (`ahead.blood`, section 6.5).
- A wheel tick is drawn before the page answers. The offset it will leave is predicted from the last answer and clamped to the largest offset. The strip snapshot goes into WebKit's queue after the `wheel()` call, so it shows the scrolled page. The answer confirms the prediction or corrects the next frame.
- Any other change is a diff frame: a whole snapshot, row hashes (`shim/frame.c`) compared with what the terminal shows, and the changed runs uploaded as one image. A diff frame also runs 100 ms after the last change and corrects anything a scroll frame trusted that was not so (an image painted after its strip, an animated GIF). Rows it finds changed are dropped from the cache too. More than 24 bands make one whole image. When a strip would bring the count past 24, the thinnest neighbouring bands come again in the same strip.
- When the page knows which rows changed (`rows`, with `y0` and `y1`), the diff frame is a snapshot of those rows and a margin of 16 CSS px. For a hover the rows come from the style sheet: `page.js` reads its `:hover` rules and finds the elements they style among those the pointer left and entered. A selector it cannot read counts as every row on the screen. An open popover and a scroller inside the page report their own box. Cached images forget only the rows that changed. The frame 100 ms later still compares the whole pane.
- A frame that finds more than 12 bands 100 ms after the last change joins the thinnest neighbours, so the next changes find room under 24.
- The snapshot is a whole number of device pixels per CSS pixel wide. A pane an odd number of pixels wide leaves its last column empty. A resampled snapshot has no rows that a scroll could move.
- Writes to the tty wait for room with `select()`. macOS's `poll()` answers `POLLNVAL` at once for `/dev/tty`, and a loop around it uses a whole core until the terminal reads on.
- Something pinned that floats over rows that scroll (the outline button while the header is hidden) is a separate image placed above the bands (`z=1`). Its columns are left out of the hashes of the rows it covers.

Inside tmux (placeholders) and with `TMDR_FLAT=1` every frame is still one whole image. `TMDR_VERIFY_BANDS=1` composes the bands after every diff frame and logs the rows that differ from the snapshot. `TMDR_PERF_LOG` logs every frame. `scripts/perf` drives a Rex tab and reports from those logs.

The plan, as written before the code:

The terminal shows a list of bands, top to bottom. A band is a full-width slice of one uploaded image: `(image, placement, src_y, dst_y, h)`. Bands partition the pane, so there is no z-order to reason about.

`Presenter.commit(scroll_y, out)`:

1. `dy = scroll_y − front_scroll_y`. `diff_rows(front, back, …, dy)` labels each row of the new frame `Same` (equal to the same row of the old frame), `Moved` (equal to the old row `dy` lower) or `Changed`, and merges them into runs (runs shorter than 8 rows between changed runs join them). The shift is a hypothesis that the comparison proves row by row: a sticky header comes out `Same`, scrolled text `Moved`, a hover or a patch `Changed`, with no knowledge of the page's layout.
2. Build the next band list. A `Same` run keeps the slices of the old bands under it. A `Moved` run takes the slices of the old bands under `[y+dy, y+h+dy)` and moves them up by `dy`. A `Changed` run becomes one new image holding those rows.
3. Emit: one upload per changed run; `a=p` for every band (re-using a band's placement id moves it in place); deletes for placements and images no band uses.
4. Flatten instead (upload the whole back buffer as one image, delete the rest) when the size changed, when more than `max_bands` (24) bands would remain, when live image bytes exceed twice the pane, when changed rows exceed 60 % of the pane, or `TMDR_BANDS=1`. A flatten also runs 150 ms after the last frame when more than 8 bands are on screen.
5. Append one `a=q` query with a fresh id. Its `OK` is the ack: until `Input.ImageAck` arrives, `busy()` is true and the pacer holds the next capture. A slow terminal or an ssh link then drops intermediate frames instead of queueing them.
6. Swap `front` and `back`.

The loop wraps what `commit` wrote in `CSI ?2026h … CSI ?2026l` and writes it once.

A band is placed with the cursor at cell row `dst_y / cell_h` and `Y = dst_y % cell_h`:
`ESC _G a=p,i=<image>,p=<placement>,x=0,y=<src_y>,w=<px_w>,h=<h>,Y=<offset>,C=1,q=2 ESC \`.

Media, chosen once by the probe: `t=s` (a fresh POSIX shm object per upload, which the terminal unlinks), else `t=t` (a temp file whose name contains `tty-graphics-protocol`), else `t=d` with `o=z` in 4096-byte chunks. With `Placer.Cells` (tmux: Unicode placeholders, which have no pixel offsets or source rectangles) bands snap to cell rows and a `Moved` run is used only when `dy` is a whole number of cells; otherwise it counts as changed.

### 6.3 Expected cost

These are the design's estimates for the band presenter, written before it existed. Measured with `scripts/perf` in a 161×40 Rex tab (2898×1480 px, 2 device pixels per CSS pixel), median of 3 runs, at a load average of 5 to 7. Before rows were taken ahead, a wheel tick of 40 px took 1.2 to 1.3 ms of wall time on our side, and the first graphics byte reached the tty 1.3 to 1.4 ms after the wheel report, against 3.7 to 4.0 ms for the Electron app.

With rows taken ahead, 40 ticks down and 40 up on README.md, 3 alternating runs, at a load average of 3.6 to 4.1:

| | First version | Strip snapshots | Rows taken ahead |
|---|---|---|---|
| Wheel to first graphics byte, median | 8.9 to 9.7 ms | 1.1 to 1.3 ms | 0.1 ms |
| CPU per tick, all frames with the settle | 10.8 to 11.4 ms | 0.40 to 0.42 ms | 0.05 ms |
| CPU of a scroll frame, median | none, all whole | 0.39 to 0.41 ms | 0.013 ms |
| CPU per tick of the whole tmdr process, the scroll and 2 s after | 13.4 to 14.3 ms | 2.8 to 3.0 ms | 2.7 to 3.0 ms |
| CPU per tick of the WebContent process | 8.6 to 9.3 ms | 7.5 to 8.0 ms | 7.8 to 8.8 ms |

The work of the snapshots moved off the tick, it did not go away. The WebContent process uses 80 to 90 ms of CPU per second for README.md's animated GIF, scrolling or not. A hover frame takes 1.0 to 1.1 ms, against 5.0 to 6.1 ms for a whole snapshot. A key typed into the outline's filter takes 5 to 8 ms on README.md and 8 to 15 ms on DESIGN.md (one run each), most of it WebKit's layout of the list.

For a 1800×1656 px pane (11.9 MB of RGBA). "Measured" is from the spike or a probe; "estimate" is arithmetic on those.

| Frame | Our side | Bytes to the terminal |
|---|---|---|
| First frame, flatten, resize | snapshot 4–6 ms (measured) + shm copy ~1 ms (estimate) | 11.9 MB; Rex takes 12 ms until `OK` (measured) |
| Wheel tick of 40 pt | `wheel()` call ~1 ms (measured) + snapshot 3–5.5 ms (measured) + row diff ~1–2 ms (estimate: two passes over 12 MB) | one strip of 80 rows = 576 KB + ~25 `a=p` |
| Hover, typing, copy button | dirt message under 1 ms + snapshot + diff | the changed rows: tens of KB |
| Save, small edit | section 7.5: about 20–27 ms from the write to bytes on the tty, of which 5 ms is the settle wait | the changed rows |
| Idle | nothing; with a GIF in view, one small snapshot per 33–100 ms | the GIF's rows per changed frame |
| Inline medium (ssh) | as above + zlib | strip: ~50–100 KB compressed (estimate); full frame 50–70 ms uncompressed (measured) |

One wheel tick is about 6–9 ms on our side, under one 120 Hz refresh. If a larger pane makes the full snapshot the bottleneck (a 4K pane is 33 MB), the next step is to snapshot only what a scroll reveals: `WKSnapshotConfiguration.rect` costs 1.7 ms for a 900×40 pt strip. That needs the pinned rows (the header) known in advance and is left out until measured.

### 6.4 Why not a view as tall as the document

Rows past the view cannot be snapshot while the view stays where it is. Probes on macOS 26: a snapshot rectangle below the view comes back blank. `obscuredContentInsets` gives the page the right `innerHeight`, fixed positions and largest offset, but WebKit does not paint the content under the inset into snapshots. The `_snapshotRect:` SPI does not exist. `WKSnapshotConfiguration._usesContentsRect` ignores the rectangle and paints the whole document. Section 6.5 scrolls the page there and back instead.

A tall view makes scrolling free (move a crop, no WebKit work) and the coordinator's probe shows any rectangle of it renders in 1.3–3.7 ms. I rejected it: sticky and fixed elements pin to the view, so the header, the outline button and both popovers would need to be captured and placed as separate layers with their own hit-testing; `topLine`, `scrollToLine`, fragment jumps, `scroll-padding-top` and the outline's current section would all need a virtual scroll offset; a 32 MiB document is millions of pixels tall, so a viewport-sized fallback would have to exist anyway, and then there are two transports. The band presenter already brings a wheel tick under one refresh.

### 6.5 Rows taken ahead

While nothing else happens, `ahead.blood` fills the terminal with the rows a scroll would show next: a pane and a half in the direction of the last scroll, one pane the other way, in strips of 384 device rows.

A strip is a peek (`web_peek`). Three calls go into WebKit's queue back to back: scroll the page to the strip, take a snapshot of its rectangle, scroll back. The pixels equal those of a real scroll. The snapshot covers 16 CSS px more above and below, and those rows are thrown away, because WebKit leaves out ink that reaches into the rectangle from a box outside it. The conversion to RGBA, the row hashes and the copy into shared memory run on a queue of their own. The main thread only sends the upload, about 0.02 ms for each strip. The image waits in the terminal without a placement.

The page must not notice. While a peek is on, `page.js` keeps reporting the offset it had, reports no scroll at an offset the runtime already knows, and leaves the outline's current section alone. Each script answers the offset it saw, and the runtime throws a strip away when something else moved the page.

- A tick over such rows is a list of placements. It goes out before the `wheel()` call to the page.
- A strip starts 150 ms after the last change, key or scroll that no wheel tick made (a wheel tick does not hold it up), one at a time, and never with a popover open, a button pressed or a frame waiting for its ack.
- A change of kind `change` throws every strip away. One of kind `rows` drops the rows it names.
- When the images exceed four panes, the one furthest from the window goes first. Four panes of 2898×1480 px are 67 MB in the terminal. The first version kept one pane, the version with strip snapshots three.
- Taking rows ahead needs shared memory or temp files. With inline images (ssh) and inside tmux it is off. `TMDR_AHEAD=0` turns it off elsewhere, `TMDR_AHEAD=1` turns it on for inline images.

A page that shows a cached or prepared row differently from what the terminal holds, such as an animated GIF, is right again 100 ms after the last change.

## 7. Flows

### 7.1 Start-up

1. `cli.parse`. `-h`, `--skill`, usage and file errors end here: no WebKit is started. `--split` or a stdout that is not a terminal → `split.open_pane` re-runs `tmdr <file>` in a new pane and exits.
2. `Terminal.enter()` writes the mode list and all queries in one write. `Web.start()`. `Web.open(Engine)` and `Web.open(Page)` at once, so the two WebContent processes launch in parallel (123 ms each, measured for one). `Web.load_url(page, "md://local/<path>")` immediately.
3. The loop runs. Terminal replies arrive within milliseconds: `Terminal.probe` yields medium, geometry, colours. No graphics → `Terminal.leave()`, the message from `graphics-probe.ts`, exit 1.
4. The page's request arrives as `Request{task, url}` before the engine is up; it waits in `App.held`.
5. The engine page loads `engine.js` (45 ms to evaluate, measured), runs `main.ts`, calls `ready`. Blood answers with `{file, pid, colors}` (after the probe, if that is later), then replays `held`.
6. `serve` → `preview.serve(target)` → `serve.html` → `Web.respond`. First render 27 ms cold (measured).
7. The page commits. `page.js` posts `ready` → `Tell.PageReady` → `preview.parsed`. It posts `dirt` → first snapshot → flatten upload → the terminal shows the page.
8. `likelyNeeds(source)` starts the lexer and Mermaid workers only when the document has code or diagrams, as `warmFor` does today; their results arrive as follow-up patches.

Expected first frame: about 125 ms (process launch) + 45 + 27 + load + 6 + 12 ≈ 230–280 ms. The engine view is the critical path.

### 7.2 Frame

`PageSaid{dirt}` → `Pacer.mark` → `App.frame`: `Web.snapshot(page, whole, presenter.back())` → `presenter.commit(scroll_y, out)` → `term.write`. Later: `Input.ImageAck` → `presenter.acked`.

### 7.3 Scroll

1. `Input.Wheel{x, y, dy}` (±40 px per tick; several ticks in one read add up).
2. `Web.eval(page, isolated, "pageNative.wheel(x, y, dx, dy)", request)`. The page finds the scroller under the point (an open popover's list, a wide `pre` for horizontal deltas, else the root), scrolls it, chains to the parent when it is at its limit, and returns `Dirt`.
3. `Evaluated` → `Pacer.mark(sy × scale)` → frame. The snapshot is correct at once because the scroll ran in the page's main thread (probe: `scrollBy` then snapshot shows the new band).
4. `Tell.Input{mouseWheel}` (at most once per turn) → the engine's `scroll.userScrolled()` → `topLine` → editors.

Keyboard scrolling (space, page down, arrows) is a real key event; WebKit scrolls, the page's `scroll` listener posts dirt per step, each step is a frame.

I chose a script call over `scrollWheel:` because the call returns the new offset and the snapshot after it is right, where a snapshot right after a wheel event shows the old position and the scroll event that fixes this comes 0.4–8.9 ms later. It is also the same code on WPE.

### 7.4 Input

- **Key.** The engine sends each chord with pixel's key name (`"q"`, `"left"`, `"["`); `keys.blood` turns the names into key codes once, and an unknown name fails the `keys.table` call, so a new binding cannot be dropped silently. Then `KeyTable.verdict(code, mods, kind)`. `Quit` → `app.exit = 0` in Blood, so `q` works while the engine is busy. `ToEngine{command}` → `Tell.Command`. `ToPage` → `Web.key` (an `NSEvent` keyDown/keyUp; option+left in a text field becomes a word move in AppKit's text system) and `Tell.Input{rawKeyDown}`. The typing flag comes from the page itself: `page.js` posts `{t:"typing"}` on focusin, focusout and before each dirt message, and Blood sets `KeyTable.typing` from it. (The first version had the engine ask `page.typing()` after each input and send `keys.typing`, as `askTyping` does in Electron; the answer raced WebKit's queue of input events, so a queued click could focus the filter after the answer, and a field hidden by escape kept the focus until after it.)
- **Pointer.** Position ÷ scale → CSS pixels. Down, up and drag → `Web.pointer` with the click count Blood computed. Move → at most one in flight: `Web.pointer(move)` (the shim uses `_simulateMouseMove:`) and `Web.eval("pageNative.pointer(x, y)")`; the answer sets OSC 22. Hover repaints arrive as dirt from `mouseover`.
- **Paste.** `Input.Paste{text}` → `Web.insert_text`. The clipboard is not touched.
- **cmd+c** (when the terminal passes it) → `pageNative.selection()` → `plat_clipboard_write`.
- **Focus** in or out → `Web.pointer` leave on focus out, so hover clears.

### 7.5 Save

1. The editor writes. The vnode source of the file fires at once (`fs.watchFile` in `node-fs.ts` is a file watch plus the 100 ms stat poll; `fs.watch(dir)` is a vnode source on the directory, which sees a rename-over save). `PathChanged{token}` → `Tell.FsChanged{id}`.
2. Engine: `FileWatch.#check` → `fs.stat` → `settledStat` (5 ms timers, precise in the hidden view) → `onSaved` → `Preview.#applySave`.
3. `readSource`: `fs.stat`, `native.readFile` (a fetch of `tmdr://engine/fs?path=…`, answered by `web_respond_file`), `fs.stat`. `decodeSource` in TypeScript.
4. Render (6–8 ms warm for the README) → `planUpdate` → `page.patch(...)` → `page.eval` → Blood → `Web.eval(page)` → `Evaluated` → answer to the engine.
5. The page's MutationObserver posts dirt → frame: only the rows the patch changed are uploaded.

Budget: 5 ms settle + ~1 ms of calls + 6–8 ms render + 2–5 ms patch and layout + 6–9 ms frame ≈ 20–27 ms. A plan of `reload` goes `scroll.rememberTop()` → `page.reload` → `Web.reload` → `serve` again, as today.

### 7.6 Link click

1. `Web.pointer(down, up)` → WebKit activates the link → `decidePolicyForNavigationAction` → `NavAsked{nav, url, kind: Link}` → `Tell.NavAsked`. The `Tell.Input{mouseUp}` of the same click is earlier in the same batch, so `clickedJustNow()` is true.
2. Engine: `keepInPane(url)` unchanged. `md://copy/N` → `page.copiedText` → `clipboard.write`. `md://history/N` → `history.travel`. A local Markdown file → allow, `preview.leaving()`. Another local file → `open.reveal`. http, https, mailto → `open.external`. Then `nav.decide(nav, allow)` → `Web.decide`.
3. Allowed: `Request` → `serve` → page → `ready`. A fragment link: no request; `NavInPage{url}` → `closeOutline`, `history.paint`, `scroll.userScrolled`.

Navigations Blood started itself (`page.load`, `page.reload`, `page.goTo`) are allowed in the shim without a question. `target=_blank` arrives as `NavAsked{new_window: true}`; allow means load it in the same view.

### 7.7 History

- ctrl+o → `Verdict.ToEngine` → `history.travel(older)` → `entryFor(travel, active, length)` with `native.sync("history.get")` → `page.goTo(index)` → `Web.go_to`. `web_history` reports the pending index as active until the traversal commits or fails, which is what `Entries.getActiveIndex` promises.
- Another document: WebKit restores it from the page cache and does not ask the scheme handler. `page.js` posts `restored` → `preview.restored()` → `leaving()`, `page.reload()` → served again with a fresh generation; WebKit keeps the scroll offset across the reload. The pacer takes no snapshot between `restored` and the reload's first dirt, so the stale page is never shown.
- The same document at another fragment: `NavInPage`.
- Tabs: `history.paint()` → `trailOf(urls, active)` → `page.showTabs(html)`, unchanged.

### 7.8 Theme change

`CSI ?997;1|2n` or an OSC 10/11/4 reply that differs → `Input.ColorsChanged` → `Tell.Colors` → engine: `scheme.set(colorScheme(bg))` → `Web.set_dark` (drives `prefers-color-scheme`, `#gh-dark-mode-only` and `<picture>`), `preview.coloursChanged()` → reload → `serve` with the new stylesheet.

### 7.9 Resize

`Input.Resized{geometry}` (in-band, or WINCH + `TIOCGWINSZ`) → `Web.resize(page)` → `presenter.resize` (new buffers, all images deleted) → mark dirty → a flatten frame. Only the latest size of a burst is applied.

### 7.10 Quit, signals, crashes

- `q`, ctrl+c → `Verdict.Quit` → exit 0. TERM, HUP, INT → 143, 129, 130. The parent pid changing (checked every second) or the tty closing → 0. `quit(code)` from the engine → that code.
- `App.stop`: close the sync socket and unlink it, close the views, `Terminal.leave()` (the exact reset bytes, then termios). All OS resources are Blood's, so the engine needs no turn to clean up.
- A crash in our process: `plat_crash_reset` installed handlers that write the reset bytes and restore termios with async-signal-safe calls, then re-raise. A Blood trap goes through `std.os.ExitCleanup` to the same bytes.
- `ProcessGone{page}` → reload the page. `ProcessGone{engine}` → open a new engine view and reload the page: the engine holds nothing that the files and the page's history cannot rebuild. `ProcessGone{worker}` → `Tell.WorkerGone`, which `hidden-window.ts` treats as a discarded window.

## 8. Build and packaging

```
pnpm build:native
  1. esbuild src/engine/main.ts  → packages/tmdr-native/gen/engine.js   (IIFE, browser; node:fs|path|url aliased; KaTeX CSS as text with fonts as data: URLs)
  2. esbuild page script         → packages/tmdr-native/gen/page.js     (INSTALL + pageNative)
  3. esbuild gpu-lexer           → packages/tmdr-native/gen/lexer.js    (IIFE exposing lex)
  4. copy mermaid.min.js, skills/…/SKILL.md, engine.html → packages/tmdr-native/gen/
     and pixel's Ghostty and iTerm2 scripts                → packages/tmdr-native/gen/ghostty.js, iterm2-*.applescript
  5. node scripts/gen-bridge.mjs → packages/tmdr-native/bridge_gen.blood
  6. blood build tmdr.main -o dist/tmdr                   (compiles wk.m, mac.m, assets.c)
```

As built: `pnpm build:native` does steps 1 to 4 into `packages/tmdr-native/gen/`, and `pnpm build:native:bin` does that and then step 6
into `packages/tmdr-native/build/tmdr`. Step 5 is not there: `tmdr --bridge-selftest` compares the protocol instead.

```blood
Package {
    name: "tmdr"
    entry: "tmdr.main"
    deps: [Dep { name: "terminal", source: .Blood }]
    ffi: Ffi {
        symbols: ["web_*", "plat_*", "asset_*"]
        macos: Link {
            c_sources: ["shim/macos/wk.m", "shim/macos/mac.m", "shim/assets.c"]
            c_flags: ["-fobjc-arc"]
            frameworks: ["AppKit", "WebKit", "CoreGraphics", "UniformTypeIdentifiers"]
        }
    }
}
```

Everything is inside the binary: `engine.js` (about 2 MB with the KaTeX fonts, 296 KB of woff2, as data URLs), `page.js`, `lexer.js`, `mermaid.min.js` (5.7 MB), `SKILL.md`. About 10 MB in all. Nothing is written to disk at run time: the engine and its assets come from `tmdr://engine/…`, the workers from `load_html` with an https base URL followed by one `web_eval` of the embedded script. The Mermaid worker keeps its CSP in a `<meta>` and gets a content rule list that blocks every load.

Distribution with no Node: a tarball per platform on the GitHub release and a Homebrew formula. The npm package holds both renderers: `src/bin.ts` runs the binary from a platform package for `--renderer native`. On Node 22.15 and later it replaces itself with the binary (`process.execve`), so no Node process stays; older versions keep one as the parent.

## 9. Linux

An experiment that no npm package has. It builds and passes the tests on Arch, and the same binary passes the self-test on Debian unstable. Debian 13 has WPE WebKit 2.48, which is too old, and Ubuntu and Fedora do not package it. `shim/linux/wpe.c` implements `web.h` with WPE WebKit and `shim/linux/linux.c` the part of `plat.h` that is not plain POSIX (`shim/posix.c` is). The Blood code is the same.

**No window system.** tmdr never opens a window, so it does not need one on Linux. WPE lets a program bring its own display: `wpe.c` has one that is only this process's memory. tmdr asks no Wayland compositor and no X server for anything, and is the same under Wayland, X11 and XWayland, on a console and over SSH. The terminal is the only program that talks to the desktop.

| What a desktop would answer | Where tmdr gets it |
|---|---|
| Pixels | `webkit_web_view_get_snapshot`, drawn on the CPU. It comes after the scripts asked for before it, as on macOS. The frames WebKit pushes to a display are acknowledged and dropped: waiting for them took 33 ms where a snapshot took 16 ms (2898×1480 pixels, median of 60) |
| Scale | The height of the terminal's cells in pixels. Wayland tells no program where another's window is, XWayland may scale behind the terminal's back, and SSH has no display. `PIXEL_DISPLAY_SCALE` overrides it |
| Clipboard | The terminal, with OSC 52, through tmux's passthrough inside tmux |
| Opening a link | `xdg-open`, only with `DISPLAY` or `WAYLAND_DISPLAY` set: without a desktop it would start a browser made for the terminal inside this one |

**What differs from macOS.**

- gpu-lexer runs on the CPU. It needs WebGPU, and WPE WebKit 2.54 offers no `navigator.gpu`, even with its WebGPU feature on. `src/engine/lexer-cpu.ts` gives gpu-lexer a device with the few calls it makes, and `lexer-model.ts` does its shader's arithmetic with its own weights, so the colours are the GPU's: 6 of 557,203 characters in 70 texts differed. On 3 cores, 600 characters take 8 to 30 ms and 100,000 take 1.4 s, in the lexer's own view. macOS uses this too when it has no GPU adapter. A new gpu-lexer may have another model; `test/unit/engine-lexer.test.ts` then fails.
- WebKit's processes run in bubblewrap. Where that cannot start, WebKit aborts, so `web_start` tries it first and tmdr says what is missing.
- Scrollbars are off, because WebKit's lie unseen over the page's right edge and take the clicks meant for the outline button.
- On a scale that is not whole, every scroll step is a new snapshot (`App.whole_scale`).

## 10. Risks, ranked, and how to retire each cheaply

| # | Risk | Evidence so far | Cheapest way to retire | If it holds |
|---|---|---|---|---|
| 1 | Hover needs the testing SPI `_simulateMouseMove:` | Public `mouseMoved:` and `mouseEntered:` deliver nothing; the SPI works | One hour on a public path (a real window ordered in at alpha 0, events through `NSApp sendEvent:`). Guard with `respondsToSelector:` | No `:hover` styles; the cursor shape and clicks still work, since they do not use it |
| 2 | The window subclass that claims to be key and visible stops fooling WebKit in a later macOS | Works on 26.6, also after 75 s idle | An e2e check that `document.hidden` is false and a transition ends | Order the window in off screen or at alpha 0 (the spike's placements 0 and 2 render) |
| 3 | Band placement differs between terminals (crop with pixel offset, replacing a placement, memory) | Rex answers OK; not checked on screen | A colour-bar page scrolled 200 times in Rex, Ghostty, kitty, WezTerm, compared with a flatten; give the e2e fake terminal a compositor for `a=t`/`a=p`/`a=d` | `TMDR_BANDS=1` for that terminal: whole frames, 12 ms each |
| 4 | Page cache restores skip the scheme handler | Measured: `persisted=true`, no request | Unit 7's tabs test with an edit made while away | Already handled by reload-on-restore |
| 5 | The protocol list drifts between TypeScript and Blood | Not tested | Generate `bridge_gen.blood`; CI diff | Nothing further: a stale file fails the build |
| 6 | Paints with no event are missed (image decode, GIF frames, caret) | Scroll, mutation, load do post | A GIF, a late image and the filter caret in an e2e page; tune the trailing capture and the watch poll | Shorter poll interval at more CPU |
| 7 | gpu-lexer does not lex in WKWebView's WebGPU | `navigator.gpu`, adapter and device exist | Run `lex("x")` in a worker view (30 lines on top of the spike) | Code blocks stay uncoloured, as when the lexer is off today |
| 8 | `diff_rows` in Blood is slow | `std.slice.eq` exists | Bench on two 12 MB buffers; target under 2 ms | `memcmp` through the shim |
| 9 | `pkg/terminal`'s decoder lacks SGR-pixel coordinates or Kitty replies | `Event.Mouse` has sub-cell fields; `Unknown{span}` exists | Feed it recorded bytes in a unit test | A 40-line pre-parser for `CSI < … M/m` and `ESC _G … ESC \` in `term.blood` |
| 10 | `theme.ts` does not match pixel's `makeTheme` | Not tested | Port with pixel's values as fixtures; the dark, light and grey e2e terminals | Colours differ slightly from 1.2 until fixed |
| 11 | Four WebContent processes cost memory and start-up | 123 ms per launch, in parallel | Measure RSS and first frame in unit 6 | Run the engine in a `JSContext` (rationale): the port does not change |
| 12 | Synthetic drag does not select text | Click, wheel and typing work (coordinator's probe) | Add `mouseDragged:` to `input.m` | Selection through script (`caretRangeFromPoint`) |
| 13 | No parent process to reset the terminal after a crash | Not tested | Kill the binary with SEGV in an e2e test and compare the bytes | A small watcher child that resets the tty when the parent dies |
| 14 | A 4K pane makes the snapshot the bottleneck | 3–5.5 ms at 1800×1920 | Measure at 3840×2160 | Strip-only snapshots (section 6.3) |
| 15 | The root scrollbar is gone | Overlay scrollbars are not in snapshots; legacy ones are hidden by CSS for a stable width | Ask whether it matters (rationale) | A native indicator as a second column of bands |

## 11. Build plan

Each unit ends with a check that can fail, and the next unit starts only when it passes.

| # | Unit | Check |
|---|---|---|
| 0 | `native/` package: `web.h` + `wk.m` (start, wait, watch fd, views in the claims-visible window, load, eval, scheme tasks, snapshot, event queue), `plat.h` + `mac.m`, `assets.c` | `blood build` succeeds; a smoke command loads an embedded page and prints the snapshot size and `document.visibilityState` |
| 1 | Engine bundle and bridge: `protocol.ts`, `native.ts`, the `node:*` shims, `gen-bridge.mjs`, `main.ts`; `tmdr --dump-html <file>` | the dump equals Node's `createRenderer` output byte for byte over the Markdown fixtures; vitest covers the shims against a fake `native` |
| 2 | Terminal session and a whole-frame presenter: enter, probe, size, colours, Kitty media, ack, leave, crash reset | the page shows in Rex; `q` and ctrl+c exit 0 and the reset bytes equal `TERMINAL_RESET`; the no-graphics message matches |
| 3 | Input: wheel through `pageNative.wheel`, pointer and hover, keys through the chord table, typing, paste, cursor shape | scrolling works; a click follows a link; hover colours a link; `q` types in the outline filter and quits elsewhere |
| 4 | Saves: watches, settle, patch, reload | an edit appears in place without losing the scroll position; `sed -i` and rename-over saves are caught |
| 5 | Navigation: link policy, copy buttons, history, tabs, page-cache restore, notices, other local files | ctrl+o and ctrl+i travel; tabs appear from the second document; a document edited while away is fresh on return |
| 6 | Workers: gpu-lexer and Mermaid | code blocks get colour spans and a diagram becomes an image after the follow-up |
| 7 | Theme: colours, scheme, mode 2031 | a dark and a light terminal give the right page; a colour change reloads |
| 8 | Editor sync socket | Neovim scrolls the preview and the preview scrolls Neovim |
| 9 | CLI: `--split`, `--size`, `--skill`, `-h`, the error strings, signals, exit codes | each message and exit code matches today's CLI; a split opens in Rex |
| 10 | Native e2e harness: pty runner, fake terminal, debug channel | the ported checks of units 2 to 9 run as scripts |
| 11 | Band presenter, then dirty-region polling for animated images | composing the emitted bands equals the frame in a property test; scrolling uploads only the revealed strip |
| 12 | Packaging | the binary runs with `PATH=/usr/bin:/bin` and no Node |

## 12. Windows

A shim and a harness, and no tmdr yet: the runtime does not build for Windows. `shim/windows/web.cpp` implements `web.h` with WebView2, `plat.cpp` implements `plat.h`, and `loop.cpp` is the one loop. `harness.cpp` drives both headers, by hand (`shim/windows/README.md` says how) or in `.github/workflows/native-windows.yml`.

**None of it has run on Windows.** It compiles with a cross-compiler. This section says how it is meant to work. The DevTools calls for scripts, input, history and pictures did what `web.cpp` expects of them in headless Chromium on macOS.

**No window anybody sees.** WebView2 wants a parent window. Each view has one that is never shown. WebView2's own functions cover views, navigation and custom schemes. The rest goes through the DevTools protocol, which WebView2 carries in the process: nothing listens on a port.

| What `web.h` asks | Where WebView2 has it |
|---|---|
| Pixels | `Page.captureScreenshot`, a PNG with `optimizeForSpeed`. `CapturePreview` answers only while the view is visible (MicrosoftEdge/WebView2Feedback#579). `probe.cpp` times the alternatives |
| The isolated world | `Page.addScriptToEvaluateOnNewDocument` and `Runtime.addBinding` with the world's name, `Runtime.evaluate` with its id |
| `md:` and `tmdr:` | Custom schemes. WebView2 learns them when it starts, so `web_open` takes no other |
| Blocking calls of the engine | `prompt`, as elsewhere, answered from `ScriptDialogOpening` |
| `web_decide` | `NavigationStarting` wants its answer at once. The shim cancels the navigation, asks, and starts it again |
| `web_load_html` with a base URL | The view goes to the base URL and the shim answers it with the text. `NavigateToString` takes no base URL and 2 MB at most |
| Input | `Input.dispatchMouseEvent`, `dispatchKeyEvent` and `insertText`, with `Emulation.setFocusEmulationEnabled` |
| History | `Page.getNavigationHistory`, without the `about:blank` a view starts with |

**What differs from macOS.**

- Paths. The runtime keeps POSIX paths: `C:\Users\x` is `/C:/Users/x` there, as in a file URL, and `\\server\share` is `/UNC/server/share`. `plat.cpp` takes both forms and answers the first, but for `plat_temp_put`, whose path the terminal opens. The runtime converts its command line.
- Shared memory is a named file mapping, which WezTerm opens for `t=s`. It lives as long as a handle to it, so the shim holds one until `plat_shm_unlink`, which the presenter calls after the ack.
- `web_peek` cannot send its three steps at once, because the browser takes the picture later than the script behind it runs. Each step waits for the one before, and what the runtime does to the page meanwhile waits for all three.
- The console has one handle for input and one for output. `plat_tty_open` answers one fd for both. Its input comes as records, which the shim turns into UTF-8.
- The console knows no pixels, so the cell size is the terminal's answer to `CSI 16 t`.
- Closing the window is SIGHUP and Ctrl+Break is SIGINT. Windows ends the process a few seconds after the first, and at once when its handler returns, so the handler does not return.

**What the runtime must do differently.** Every terminal on Windows runs programs behind a pseudoconsole (ConPTY), and it changes the probe and the ack:

- ConPTY answers DA1 itself, before the terminal has answered the graphics queries. The probe must wait on after DA1; Vim gives it 250 ms.
- Older versions lose the `OK` of a graphics query (microsoft/terminal#20952). The probe then needs the terminal's name, and the ack another question.
- The probe of `t=s` must say `S=3`. A mapping is a whole number of pages, and WezTerm takes all of it otherwise.
