# How the native renderer works

One process does what `tmdr` does without Node or Electron. A runtime in Rust owns the terminal, the files and the
processes. A hidden WebKit view shows the page, and a second hidden view runs the TypeScript engine that renders it. The
structure comes from a first version written in Blood, with the same shims.

## 1. Evidence

The probes are in `experimental/probes/`. They ran once each on an Apple M5 with macOS 26.6 that was doing other work, so
the numbers are rough. Nobody has repeated them since.

| Question | Result |
| --- | --- |
| Blocking call from the engine to the runtime, `prompt()` answered by `WKUIDelegate` | 37 µs each |
| Async call with a reply, `WKScriptMessageHandlerWithReply` | 1000 awaited calls in 53 ms |
| An engine page with an https base URL | Loads in 123 ms. It is a secure context and has `navigator.gpu` |
| `md://` pages with the CSP `script-src 'none'` and a user script in an isolated world | The page's scripts do not run, the user script does |
| Fragment navigation | No commit event. KVO on `URL` reports it |
| Going back to an earlier document | WebKit takes it from its page cache and does not call the scheme handler |
| A window that was never shown | `document.hidden` is true, `requestAnimationFrame` never fires and a transition never ends |
| The same with a window subclass that says it is visible and not occluded | `document.hidden` is false, frames fire and transitions end |
| `setTimeout(5)` in such a view | 5 to 6 ms, also after 75 s idle |
| `scrollBy` in the isolated world, then a snapshot at once | The snapshot shows the new position |
| `scrollWheel:`, then a snapshot at once | The snapshot shows the old position. The scroll event comes 0.4 to 0.8 ms later, once 8.9 ms |
| Hover through `mouseMoved:` and `mouseEntered:` | Nothing happens. `otherMouseDragged:` with no button pressed works |
| The root scrollbar in a snapshot | Not painted, so a scroll only shifts pixels |
| Web globals in a bare `JSContext` | No `URL`, `TextDecoder`, `AbortController` or `setTimeout`. So the engine runs in a view |

A snapshot of 1800×1656 pixels took 4 to 6 ms. Rex took 12 ms to read an 11.9 MB frame from shared memory.
`src/render.ts` took 27 ms for the first render in a hidden view and 6 to 8 ms after that.

## 2. Parts

| Part | What it does |
| --- | --- |
| `crates/tmdr/` | Embeds the files of `gen/` and starts `tmdr_core::commands::main` |
| `crates/tmdr-core/` | All the logic, with no unsafe code. `src/sys/` has the traits it reaches the system through |
| `crates/tmdr-sys/` | Compiles the shims and implements the traits. The only crate with unsafe code |
| `shim/` | The system behind `web.h` and `plat.h` |
| `../../src/engine/` | The TypeScript in the engine view, and the script in the page |

In `tmdr-core`, `app.rs` has the state and handles what WebKit says. `run_loop.rs` is the loop, `screen.rs` the input and
the timers of the screen. `frames/` decides what to capture and send, `term/` reads and writes the terminal, `engine/`
answers the engine's calls, `split/` opens panes, `hostfs.rs` has files and watches, and `syncsock.rs` the editors' socket.
`sim_tests.rs` runs all of it against a simulated page and terminal.

## 3. The boundaries

### 3.1 The shim's C API

`shim/web.h` is the web engine: the run loop, views, scripts, scheme requests, navigation, input and snapshots.
`shim/plat.h` is the rest of the system: the terminal device, files, sockets, watches, signals, shared memory, the clipboard
and the crash handler. Neither names a type of Apple's or of WPE's. Strings are a pointer and a length, in UTF-8.

The shims never call into Rust. Every callback puts an event into the queue of `shim/events.c`, and the runtime takes the
events out after `web_wait`. Error numbers are macOS's on every system. A test compares `crates/tmdr-sys/src/bindings.rs`
with the two headers.

WebKit wants the main thread. `tmdr_sys::MainThread` proves that the caller is on it, and `LiveWeb` cannot be made without
one.

There are three kinds of view, all with a data store that is not kept:

| View | Loaded from | How it talks to the runtime |
| --- | --- | --- |
| Page | `md://local/<path>`, through the scheme handler | `page.js` in an isolated world posts messages. The page's own scripts do not run |
| Engine | `tmdr://engine/index.html`, then `engine.js` as a script | Async calls with a reply, blocking calls through `prompt()`, and events in one script call per turn |
| Worker, for the lexer or Mermaid | HTML with the base URL `https://<kind>.tmdr.invalid/`, then its embedded script | Scripts the engine asks for |

On macOS each view sits in a window that is never shown and says that it is key, visible and not occluded
(`shim/macos/wk.m`). A closed view is emptied and kept, because WebKit's Screen Time observer throws when one goes away.

### 3.2 The JavaScript side

`src/engine/protocol.ts` lists every call, blocking call and event with its types. `engine/bridge.rs` answers the calls
and `engine/tells.rs` writes the events. A unit test and `tmdr --bridge-selftest` compare the lists.

- `native.ts` is the only engine module that talks to the runtime.
- `node-*.ts` stand in for Node's modules in the bundle, so that `preview.ts`, `history.ts`, `watched-file.ts`, `sync.ts`
  and the render pipeline are the files the Pixel renderer uses.
- `chords.ts` asks the real `commandFor` about every key and sends the runtime a table. The runtime then knows without
  asking which keys are commands. A key name it does not know fails the call.
- `theme.ts` makes the page's colours from the terminal's.
- `page-native.ts` and `film.ts` are part of `page.js`. They scroll, find the cursor's shape and the selection, scroll the
  page for the rows taken ahead, and tell the runtime what changed.

A change message has a kind. `scroll` means that only the page moved, `rows` names the rows that changed, and `change` means
anything. It also has the scroll offset, the end of the pinned header and the place of open popovers and animated images.

## 4. Terminal session

`term/session.rs` enters the alternate screen, turns the modes on and sends all its questions in one write. The answers say
which image medium works, the colours and the size. The runtime waits 3 seconds for them. Without Kitty graphics it prints a
message and exits with code 1. Leaving writes one fixed reset string and restores the terminal's settings.

The first medium that works is used: shared memory, temporary files, or the image data in the escape codes, compressed and in
chunks of 4096 bytes. `TMDR_MEDIUM=shm|file|direct` picks one.

The terminal is one of two devices (`Device` in `session.rs`). Usually it is the tty. With `PIXEL_TERMINAL_STREAM` set it is
the Unix socket at that path, with a program at its other end that passes the bytes on. The Rex plugin starts tmdr this way
(`src/rex/programs.ts`), and the Pixel renderer reads the same variables. What differs from a tty:

- There are no settings to change or restore. A crash writes the same reset and message.
- `PIXEL_TERMINAL_SIZE` has the first size, such as `80x24,640x384` in cells and pixels. Later ones come as in-band reports
  (`CSI 48 t`). Every report makes the next frame whole, because Rex sends the size again when it wants a redraw.
- tmdr exits with code 0 when the socket closes, as it does when a tty goes away. A write waits for a slow reader in the same
  way too. At the end the reset is sent once, since a socket has no output that could be dropped.
- tmdr never opens a pane, whatever stdout is.

The socket carries no environment. Whoever starts tmdr passes it the variables of the terminal at the other end.

Input comes from the terminal and the editors' socket only. tmdr watches no input of the rest of the machine.

## 5. One thread, one loop

A turn (`App::turn`) is:

1. `web_wait` runs the system's loop until an event is there or the nearest deadline has come.
2. The runtime handles every event. The terminal and the sockets are events too, so this is where input is read.
3. `tick` runs the timers and makes at most one frame.
4. Everything the engine should know goes out in one script call.

On macOS the terminal and sockets are dispatch read sources that stop after one event. `web_wait` starts them again, so
input that nobody read is reported again. Signals and watched paths are dispatch sources as well. A snapshot runs the loop
inside itself for at most 5 seconds, and what arrives meanwhile waits in the queue.

Only the pixel work of a strip taken ahead (section 6.5) runs on another queue. No Rust code runs there.

Writes to the terminal wait for room. macOS's `poll()` answers `POLLNVAL` for `/dev/tty`, so the shim uses `select()`.

## 6. Frames

### 6.1 Capture

The page view has the size of the pane. The sticky header, popovers and fragment jumps then work as in a browser. The view is
a whole number of CSS pixels wide, and a pane with an odd number of pixels leaves its last column empty. A resampled
snapshot has no rows that a scroll could move.

WebKit does not say when it paints, so `page.js` says when the page changed. The runtime makes a frame:

- when something changed and the terminal has acknowledged the last frame. Changes during a frame become one.
- once more, 100 ms after the last change. That finds what no event reported, such as an image decoded late.
- when an animated image is due (section 6.6).

Every frame ends with a query that the terminal answers. A slow terminal or ssh link then skips frames instead of queueing
them. When no answer comes in 1.5 seconds, the runtime sends the frame once more as one image, and waits longer for the next.

No frame goes out before the page's first change message, because until then the view is empty. When a document is left, the
last frame stays until the next one is ready, for at most 3 seconds.

### 6.2 Bands

The terminal shows a list of bands. A band is a full-width slice of an uploaded image, and the bands fill the pane without
overlapping. `frames/bands.rs` is the model, `frames/frame.rs` decides what to capture, and `frames/present.rs` writes the
commands.

- **Scroll.** Each image knows which rows of the document it shows. The bands move to the new offset, and a snapshot of only
  the missing rows fills the gap. Images that no band shows stay in the terminal, up to four panes of bytes, so scrolling
  back uploads nothing.
- **Wheel.** One tick is 40 CSS pixels. The runtime predicts the new offset and draws before the page answers.
  The answer confirms it or corrects the next frame. The scroll is a script call and not a wheel event, because a snapshot
  right after a wheel event shows the old position.
- **Change.** The runtime takes a snapshot, hashes its rows and uploads those that differ from what the terminal shows. When
  the page named the rows, the snapshot covers only those and 16 CSS pixels around them. For a hover, `page.js` finds them
  from the `:hover` rules in the style sheets.
- **A page that moved on.** WebKit does things in order, so what the page said before a snapshot is in the queue when the
  snapshot is back, wheel answers included. When that says that the page changed or is at another offset, the rows do not
  go next to older ones and a snapshot of the whole pane follows (`page_moved_on`).
- **Settle.** The frame 100 ms after the last change compares the whole pane and corrects anything the others got wrong.
- **Limits.** A pane has at most 24 bands. More become one whole image, or the thinnest neighbours are joined. The settle
  frame joins them down to 12.
- **Floating button.** The outline button over scrolling text is an image of its own above the bands. The hashes of the rows
  below leave its columns out. Its image begins at the corner of a cell, with clear pixels around the button. WezTerm paints
  cell by cell, so a pixel offset would push a part of it under the bands of the next cell row.
- **Placing.** Every frame takes all bands and the button away and places them again, also those that did not change. When
  WezTerm places an image on a cell, it doubles the images the cell already has. With an animated image over kept bands it
  used all memory within seconds.

Inside tmux and with `TMDR_FLAT=1` every frame is one whole image. tmux's placeholders have no pixel offsets.

tmux gives an answer of the terminal outside to the pane that has the keys, which reads it as typed. So a preview asks that
terminal only at start, when its own pane has the keys, and tmux itself answers for each frame (`CSI 5 n`). tmux also
drops the images of a pane that no terminal shows. The preview asks tmux once a second who shows its pane, and sends the last
frame again when that changed.

`TMDR_VERIFY_BANDS=1` composes the bands after every diff frame and logs the rows that differ from the snapshot.
`TMDR_PERF_LOG` logs every frame, and `scripts/perf` reports from it.

### 6.3 Measured cost

Measured with `scripts/perf` in a 161×40 Rex tab (2898×1480 pixels, 2 device pixels per CSS pixel), 40 ticks down and 40 up
on the root README.md, 3 alternating runs, at a load average of 3.6 to 4.1. The runtime was the first version, before Rust.
Nobody has repeated the measurement.

| | Whole frames | Strip snapshots | Rows taken ahead |
| --- | --- | --- | --- |
| Wheel to first graphics byte, median | 8.9 to 9.7 ms | 1.1 to 1.3 ms | 0.1 ms |
| CPU per tick, all frames with the settle | 10.8 to 11.4 ms | 0.40 to 0.42 ms | 0.05 ms |
| CPU of a scroll frame, median | none, all whole | 0.39 to 0.41 ms | 0.013 ms |
| CPU per tick of the tmdr process, the scroll and 2 s after | 13.4 to 14.3 ms | 2.8 to 3.0 ms | 2.7 to 3.0 ms |
| CPU per tick of the WebContent process | 8.6 to 9.3 ms | 7.5 to 8.0 ms | 7.8 to 8.8 ms |

The Electron app took 3.7 to 4.0 ms to the first graphics byte, in an earlier session with a load average of 5 to 7. Taking
rows ahead moves the work of the snapshots away from the tick. It does not remove it.

A hover frame took 1.0 to 1.1 ms, against 5.0 to 6.1 ms for a whole snapshot. A key typed into the outline's filter took 5 to
8 ms on README.md, and 8 to 15 ms on a longer document. The WebContent process used 80 to 90 ms of CPU per second for the
animated GIF of README.md.

### 6.4 Why the view is not as tall as the document

A tall view would make every scroll a move of a crop. But sticky and fixed elements belong to the view, so the header, the
outline button and the popovers would each need their own image and their own hit test. Every jump and scroll position would
need translating. A document can also be millions of pixels tall, so the view of the pane's size would still be needed.

Rows outside the view cannot be captured while it stays where it is. On macOS 26 a snapshot rectangle below the view comes
back blank. So section 6.5 scrolls the page there and back.

### 6.5 Rows taken ahead

While nothing else happens, `frames/ahead.rs` sends the terminal the rows a scroll would show next: a pane and a half in the
direction of the last scroll, and one pane the other way. It takes them in strips of at most 384 device rows, one at a time.

A strip is a peek (`web_peek`). Three calls go into WebKit's queue back to back. They scroll the page to the strip, take a
snapshot and scroll back. The snapshot covers 16 CSS pixels more above and below, and those are thrown away, because WebKit
leaves out ink that reaches in from a box outside the rectangle. The conversion, the row hashes and the copy into shared
memory run on another queue. The image then waits in the terminal without being placed.

- The page must not notice. `page.js` reports no scroll during a peek. If something else moved the page, the runtime throws
  the strip away.
- A strip starts 150 ms after the last change, key or scroll that no wheel tick made. None starts with a popover open, a
  button pressed or a frame waiting for its answer.
- A `change` throws every strip away. A `rows` message drops the rows it names.
- When the images exceed four panes, the one furthest from the window goes first. Four panes of 2898×1480 pixels are 69 MB.
- Three failures in a row turn it off.
- It needs shared memory or temporary files, and is off inside tmux. `TMDR_AHEAD=0` turns it off. `TMDR_AHEAD=1` turns it on
  for images inside the escape codes.

### 6.6 Animated images

WebKit plays a GIF, an APNG or an animated WebP and tells the page nothing. `page.js` reads the bytes of an image when it is
first on the screen, and `src/engine/film.ts` finds the time of each frame. The page cannot read an image of another site
that does not send `Access-Control-Allow-Origin`, and `film.ts` does not know SVG or AVIF. Those count as still images.

Every change message has the rows of the animated images on the screen, the shortest frame time and the length of a round.
The runtime then looks at those rows (`film_waits` and `film_frame` in `frames/frame.rs`):

- once for each frame of the image, and at most 20 times a second.
- after a rest of four times as long as the last look took, the terminal's answer included.
- only when no change, scroll or answer is pending. An animated image stands still during a scroll.
- until nothing changed for one round and a second more, counted from when the next look was due. Then the image has ended.

A look that finds the same rows sends nothing. An animated image has at most three bands. Otherwise the parts of old frames
would each keep a whole image in the terminal and push out the rows taken ahead.

## 7. Flows

**Start.** `commands.rs` reads the command line. Help, `--skill`, usage and file errors, and `--split` end before WebKit
starts. Then the terminal session starts, the engine and page views open together, and the page starts to load. A request
for the page waits until the engine runs. In Rex a new pane says it has 80×24 cells until a window takes it, so the first
frame waits up to 600 ms for the real size. The lexer and Mermaid start only when the document needs them.

**Keys.** The table from `chords.ts` says whether a key quits, is a command for the engine or belongs to the page. Quitting
does not need the engine, so `q` works while it is busy, and before its table has arrived. cmd+c and ctrl+shift+c copy the
selection. kitty and WezTerm keep ctrl+shift+c for themselves, and WezTerm keeps super+c too. cmd+a selects the page. In a
terminal without Kitty's keyboard protocol, which passes no cmd on, alt+c and alt+a do the same. The page itself says when a
text field has the focus, so that letters are typed there.

**Text size.** The page's scale follows the height of the terminal's text cells, which the runtime asks for after every resize
(`CSI 16 t`). A terminal on a socket says it with its size. So the page grows with the terminal's text, and keeps its size
when the terminal moves to a display with another scale. A scale within 4% of a whole one becomes that one, because only whole scales scroll in bands.

**Pointer.** Positions are divided by the scale. The runtime counts clicks (500 ms, 4 pixels) and asks the page for the
cursor's shape, one question at a time. Losing the focus moves the pointer out of the page.

**Save.** A watch on the file or its folder fires, or a check of the file every 100 ms finds the change. The engine waits
until the file is quiet, reads and renders it, and patches the page. The patch reports the rows it changed.

**Links.** WebKit asks before it follows a link, and the engine decides. Markdown opens in the pane, other local files are
shown in the file manager, and web addresses open in the browser. Navigations the runtime started itself are allowed
without a question.

**History.** WebKit's back and forward list is the history. When the page cache brings a document back, `page.js` reports
it and the engine loads the file again, so an edit made meanwhile shows.

**Colours.** A report of a new colour scheme, or the terminal getting the focus, makes the runtime ask for the colours again.
When they differ, the engine reloads the page with a new style sheet. The focus matters because Rex reports only a change
between light and dark.

**Resize.** The view gets the new size, and the next frame is one whole image.

**End.** `q` and ctrl+c exit with code 0, TERM with 143, HUP with 129 and INT with 130. When the parent process ends or the
terminal closes, tmdr exits with code 0. `App::stop` gives the terminal back first, then closes the socket, the watches and
the views. After the reset it waits up to a second for the answers to the last frame. The shell would get them as typed text.

**Crash.** The handler in `shim/posix.c` removes the images it left in shared memory and temporary files, resets the
terminal, prints why it crashed and raises the signal again. It has its own stack, so it also runs after a stack overflow. A
panic aborts and takes the same way. When WebKit's process for the page ends, the page loads again. When the engine's ends,
a new engine starts and the page loads again. When a worker's ends, the engine opens another one when it needs it.

## 8. Build and packaging

`scripts/build-native.mjs` writes `gen/`: `engine.js` with KaTeX's styles and fonts inside, `page.js`, `lexer.js`,
`mermaid.min.js`, the engine's HTML page, the agent guidelines, and the scripts for splits in Ghostty and iTerm2.
`crates/tmdr/src/assets.rs` embeds them. The notices of the npm packages go there too, for the package. The binary has about 9.6 MB, of which Mermaid is 5.8 MB and the
engine 2.5 MB.

`crates/tmdr-sys/build.rs` compiles the shims with `cc` and links the system's libraries.
`scripts/build-native-binary.mjs` runs `cargo build --release --locked` with `MACOSX_DEPLOYMENT_TARGET=15.0`. The release
profile keeps overflow checks on.

`scripts/pack-native.mjs` puts the binary and its licence notices into `npm/<system>/`. The main npm package has these as
optional dependencies. `src/bin.ts` runs the binary for `--renderer native`. Where Node has `process.execve`, the binary
replaces the Node process. Otherwise Node stays as the parent and passes signals on.

## 9. Linux

For x64 with glibc. On Debian unstable with WPE WebKit 2.54.6 it builds and passes `cargo test`, the
self-test and `pnpm test:native`, in a container and with WebKit's own sandbox on. The binary built there also passes
the self-test and `pnpm test:native` on Arch, and the self-test on Debian testing and openSUSE Tumbleweed. Debian 13 has WPE
WebKit 2.48, which is too old, and Ubuntu 26.04, Fedora 45 and NixOS do not package it.

On Arch it also ran in kitty 0.51.1, Ghostty 1.4.0 and WezTerm 20260716, under X11 and a Wayland compositor, at scales of 1,
1.5 and 2. The screens were virtual and most runs drew without a GPU. Nobody has tried it on a real desktop.

Docker's defaults do not let bubblewrap start in a container. It needs the capabilities `SYS_ADMIN` and `NET_ADMIN`, and
seccomp and `systempaths` set to `unconfined`. `.github/workflows/native.yml` has the options, with AppArmor off too.

`crates/tmdr-sys/build.rs` names the folders of the headers. They are right for x64. Debian on arm64 has glib's in another
one.

`shim/linux/wpe.c` implements `web.h` with WPE WebKit. `shim/linux/linux.c` has the part of `plat.h` that is not plain
POSIX, and `shim/posix.c` has the rest.

tmdr never opens a window, so it needs no window system. WPE lets a program bring its own display, and the one in `wpe.c` is
only memory of this process. tmdr asks no Wayland compositor and no X server for anything.

| What a desktop would answer | Where tmdr gets it |
| --- | --- |
| Pixels | `webkit_web_view_get_snapshot`, drawn on the CPU. Waiting for the frames WebKit pushes to a display took 33 ms where a snapshot took 16 ms (2898×1480 pixels, median of 60) |
| Scale | The height of the terminal's cells in pixels, once the terminal has a size of its own. `PIXEL_DISPLAY_SCALE` overrides it |
| Clipboard | The terminal, with OSC 52 |
| Opening a link | `xdg-open`, only with `DISPLAY` or `WAYLAND_DISPLAY` set. Without a desktop it would start a text browser in this terminal |

What differs from macOS:

- gpu-lexer runs on the CPU, because WPE WebKit 2.54 has no `navigator.gpu`. `src/engine/lexer-cpu.ts` gives it a device with
  the few calls it makes, and `lexer-model.ts` does the arithmetic of its shader. Of 557,203 characters in 70 texts, 6 got
  another colour than on the GPU. On 3 cores, 600 characters took 8 to 30 ms and 100,000 took 1.4 s. macOS uses this too when
  it has no GPU adapter. A new gpu-lexer may have another model, and `test/unit/engine-lexer.test.ts` then fails.
- WebKit's processes run in bubblewrap. WebKit aborts when that cannot start, so `web_start` tries it first and tmdr says what
  is missing.
- Scrollbars are off, because WebKit's lie unseen over the right edge of the page and take the clicks meant for the outline
  button.
- On a scale that is not whole, every scroll step is a new snapshot.

## 10. Open risks

- A later macOS may stop believing the window that says it is visible. Transitions would then never end and
  `document.hidden` would be true.
- Hover uses `otherMouseDragged:` with no button pressed, which is a public call but not made for this.
  `TMDR_HOVER_SPI=1` uses WebKit's testing call instead.
- Terminals may place bands differently. `TMDR_FLAT=1` sends whole images instead.
- A video, the blinking caret and an image that decodes late show only when another frame is taken, or 100 ms after the last
  change.
- With the lexer and Mermaid open, WebKit runs four processes for the views. Nobody has measured their memory.
- Snapshots of a 4K pane have not been measured. One is 33 MB.
- The page shows no scrollbar.
