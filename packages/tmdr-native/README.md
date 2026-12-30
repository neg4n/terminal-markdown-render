# tmdr, native

This folder is a second build of terminal-markdown-render. It makes one binary that does what `tmdr` does, without Node
or Electron at run time. A small runtime written in Rust owns the terminal, the files and the processes. The TypeScript
engine from `src/engine/` runs inside a hidden WebKit view and renders the page. DESIGN.md explains how the two parts
work together.

## Build

You need Node, pnpm and Rust. Install Rust with [rustup](https://rustup.rs), which reads the version from
`rust-toolchain.toml`. On macOS you also need Xcode's command line tools, for the C and Objective-C in `shim/`.

```sh
pnpm install
pnpm build:native:bin
```

This writes the embedded files to `packages/tmdr-native/gen/` and the binary to `packages/tmdr-native/build/tmdr`.
`pnpm build:native` writes only the embedded files. The binary's crate does not compile without them, so run it once
before you use `cargo` in this folder. Run it again after a change to `src/`.

`pnpm build:native:bin` sets the oldest macOS the binary runs on, 15.0. A plain `cargo build` does not.

## Run

```sh
packages/tmdr-native/build/tmdr README.md
packages/tmdr-native/build/tmdr README.md --split right --size 0.4
packages/tmdr-native/build/tmdr --skill
```

The options, the messages and the exit codes are the same as the Node CLI's (`tmdr -h`), except `--renderer`, which the
npm package's launcher reads and removes. On macOS the binary needs nothing else at run time. The engine, Mermaid, the
lexer and the agent guidelines are inside it, and `otool -L` lists only system libraries and frameworks. It runs with a
small environment, for example
`env -i PATH=/usr/bin:/bin HOME=$HOME TERM=xterm-kitty packages/tmdr-native/build/tmdr README.md`.

It draws in terminals with the Kitty graphics protocol: Ghostty, kitty, WezTerm and Rex. Inside tmux it draws through
tmux's passthrough with Kitty's Unicode placeholders, which needs `set -g allow-passthrough on`.

## Layout

| Path | What it is |
| --- | --- |
| `crates/tmdr-core/` | All the logic. It has no unsafe code and never links the shims. The traits in `src/sys/` are all it knows about the system. |
| `crates/tmdr-sys/` | Compiles `shim/` and implements those traits on it. The only crate with unsafe code. |
| `crates/tmdr/` | The binary. It embeds the files of `gen/` and starts `tmdr-core` with the real system. |
| `shim/` | `web.h` and `plat.h`, the C API of the system, and the C that every system shares. |
| `shim/macos/` | WebKit and AppKit behind those two headers. |
| `shim/linux/` | WPE WebKit behind them, without a window system. An experiment. |
| `npm/<system>/` | One npm package per system, such as `npm/darwin-arm64/` for `tmdr-native-darwin-arm64`, with its own version. Git has no binary. |
| `gen/`, `build/`, `target/` | What the builds write. Not in git. |
| `../../src/engine/` | The TypeScript that runs inside the binary. It is in the root's `src/` because it shares most of its code with the Pixel renderer. |

## Test

In the root:

```sh
pnpm typecheck
pnpm vitest run test/unit
packages/tmdr-native/build/tmdr --bridge-selftest README.md
pnpm test:native
node scripts/rex-check.mjs [--clean-env]
```

In this folder:

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

- `cargo test` opens WebKit views, without a window, and needs libclang for the bindings test. Xcode's command line tools
  have it. `cargo test -p tmdr-core` needs neither.
- `crates/tmdr-core/src/sim_tests.rs` runs the whole runtime against a simulated page and terminal. The page answers in
  order and as slowly as the test says, and the test looks at the screen after every frame. One test makes up 320 runs of
  random scrolls, hovers and edits. `PROPTEST_CASES=2000 cargo test -p tmdr-core whatever_is_done` tries more. These tests
  say nothing about what WebKit draws.
- After a change to `shim/web.h` or `shim/plat.h`, `TMDR_BLESS=1 cargo test -p tmdr-sys --test bindings` writes
  `crates/tmdr-sys/src/bindings.rs` again. Without `TMDR_BLESS` the test fails when the file is out of date.
- `--bridge-selftest` checks that the runtime and `src/engine/protocol.ts` list the same calls and events, then runs the
  engine-side checks.
- `pnpm test:native` runs the binary in a pseudo-terminal against the fake terminal of the e2e tests
  (`test/e2e/support/terminal.ts`). `TMDR_BIN` names another binary to test. The tmux tests use the same fake terminal as
  the terminal outside tmux. One of them runs a real tmux when one is installed, and is skipped otherwise.
- `scripts/rex-check.mjs` opens the binary in a Rex tab and checks the page, scrolling, a link, a save, going back and
  quitting. `--clean-env` runs the binary with only `PATH=/usr/bin:/bin`, `HOME`, `TERM` and the check's own debug
  settings.

On every pull request, CI runs `cargo fmt`, the tests of `tmdr-core` and `cargo deny check` on Linux. When the pull request
touches the renderer, it also packs the macOS binary and runs clippy, all the tests and the self-test on a Mac.

## Add a system

For example `linux-x64`:

1. Write its folder in `shim/` against `web.h` and `plat.h`. Linux has one.
2. Add its sources, flags and libraries to `crates/tmdr-sys/build.rs`, and its test for the main thread to
   `crates/tmdr-sys/src/main_thread.rs`. `tmdr-core` and its traits stay as they are. Linux has both.
3. Add its Rust target to `about.toml` and `deny.toml`. `x86_64-unknown-linux-gnu` is there.
4. Add `npm/linux-x64/` with a `package.json` and a README, and the first bytes of its binary to
   `scripts/check-native-package.mjs`.
5. Add it to `TARGETS` in `src/native-binary.ts`, to the root's `optionalDependencies` as `workspace:^<version>`, and to
   the matrix in `.github/workflows/native.yml`.

To build on Linux, install WPE WebKit 2.54 or later with its headers, and bubblewrap (Arch:
`pacman -S wpewebkit bubblewrap`, Debian unstable: `apt install libwpewebkit-2.0-dev libgles2 bubblewrap`). Then run
`pnpm build:native:bin` in the root. DESIGN.md section 9 says how it works without Wayland or X11.

## Package and publish

```sh
cargo install --locked cargo-about
pnpm pack:native
```

`pnpm pack:native` builds the binary, puts it with its licence notices into the `npm/` package of this machine's system,
and writes the tarball to `build/`. It publishes nothing. From then on `node dist/bin.js --renderer native README.md` runs
that binary. `build/tmdr` stays as it is.

The native packages are released apart from terminal-markdown-render. A changeset that names `tmdr-native-darwin-arm64`
releases only that package, and the range `^0.1.0` in the main package takes every 0.1.x of it, so its users get the fix
when they next install. A new minor version needs a release of the main package too.

The release workflow builds the binary on a macOS runner when a native package has a version that npm does not have. Every
other release skips that job. It built and staged the first release of `tmdr-native-darwin-arm64`.

A failed build, clippy, Rust test or `--bridge-selftest` stops the release. A failed `pnpm test:native` does not, because
those tests depend on the runner's speed. Run them on a Mac before a release.

Before the first release that includes a new native package, run `scripts/release.sh setup` once. It creates the package on
npm. Until then the release stops before it publishes anything, so terminal-markdown-render cannot go out naming a package
that somebody else could take.

### Licences

The binary may contain crates under MIT, Apache-2.0, Unicode-3.0 or Zlib. `deny.toml` and `about.toml` both list them.
cargo-deny checks the crates in CI, with their security advisories, and cargo-about fails the packaging on a licence that
is not listed. A crate under another licence needs a decision first, then a line in both files.

Each npm package has the licence of tmdr, `THIRD-PARTY-NOTICES.md` for the npm packages and crates in the binary, and
`COPYRIGHT-library.html` for Rust's standard library.

## Not done yet

- Only scrolling has been measured against the Electron app (DESIGN.md section 6.3). Start-up, hover and typing
  have no comparison.
- Rows are taken ahead of a scroll only where images go by shared memory or temp files. Over ssh and inside tmux a
  scroll waits for its snapshot. A page that was just opened or saved has none for the first 150 ms.
- An animated GIF, PNG or WebP stands still while the page scrolls, and shows at most 20 frames a second. An animated SVG or
  AVIF, and an image of another site that does not let a page read its bytes (no `Access-Control-Allow-Origin`), move only
  when a frame is taken for another reason (DESIGN.md section 6.6).
- Inside tmux every frame is one whole image: the band presenter needs pixel offsets, which placeholders lack.
- There is no shared-process mode. `TERMINAL_MARKDOWN_RENDER_SHARE=1`, which makes the Node CLI reuse one running
  Electron process, does nothing here: every run starts its own process.
- Inside tmux, two previews in one tmux session can pick the same image id (one of 240, from the process id).
  Placeholder rows past the 297th are not drawn.
- `--split` was run for real only on Linux (X11, software drawing), in all four directions and with `--size`: kitty 0.51, tmux 3.8
  inside kitty, WezTerm (a build after 20240203) and herdr 0.9.5. The pane opened on the right side at the right size, the preview drew
  in it and `q` ended it. In herdr the pane then stays open with its shell, because herdr is told to type the command into it. Ghostty on
  Linux has no way to ask for a split, and `--split` says so. On macOS only Rex has been used.
- Splits in Ghostty on macOS, iTerm2, cmux, tty7, supacode and thurm were only compared with those programs' documentation or
  source. None of them ran the commands. iTerm2, cmux and supacode get no size, so `--size` does nothing there. supacode has
  announced that its next release removes the `surface` commands that `--split` uses.
- `--split` differs from the Node CLI, where pixel's commands do the wrong thing: `--size` in WezTerm, in kitty for left and up, and in
  herdr for right and down, and in kitty the window to split when another one has the focus.
- In tmux, a preview that `--split` opens in a window you are not looking at closes again at once, without a word. The Node CLI does
  the same. The cause is not known; `allow-passthrough all` does not help.
- In kitty, `--split` puts the pane on the asked side only when `enabled_layouts` has `splits`, as it does by default.
- When a terminal's command line answers something that is not JSON, the message names the problem but not always
  the same way JavaScript's `JSON.parse` does, and a missing field reads as empty where JavaScript would throw.
- Only macOS is released. The Linux shims passed the tests on Arch, but nobody has compiled the Rust crates that now call
  them there. DESIGN.md section 9 has the details.

## Known problems

Command line and panes:

- A wrong value for `--split` or `--size` is reported only when the file exists. Otherwise the message is about the file.
- In Rex and WezTerm, a list of panes that is not JSON gives the message that tmdr "could not work out which" pane this is.
- Whole numbers from 2^63 up to 1e21 in a terminal's answer all read as 9223372036854775807.
- In cmux, an id that is the text `0`, `false` or `NaN` counts as missing.
- In Ghostty on macOS, when the script that lists the terminals fails, the pane keeps a temporary folder as its directory
  and the folder stays on disk.

Keyboard and paste:

- Alt with an arrow key, sent as `ESC ESC [ A`, is read as three other keys.
- In a terminal without Kitty's keyboard protocol, alt with `[`, `]`, `_`, `P` or `O` waits for more input and takes the
  next keys with it.
- A UTF-8 character that is cut short takes the bytes after it along. `E2 82 41` types a replacement character and `A` as
  one key.
- A paste whose end never comes holds back all later input. It has no size limit.
- With Kitty's keyboard protocol, only 0 and enter of the number pad work.

Scrolling:

- When a page gets much shorter while it scrolls, two frames in a row can show rows from before and after the change. The
  frame after them is right. `PROPTEST_CASES` with a large number finds such a case now and then.

Engine and editors:

- When the engine's process ends and a new one starts, the editors' socket stays open. The new engine cannot listen on it,
  and gets `EEXIST`.
- The workers of the old engine also stay open until the new one opens workers with the same ids. An old answer that is
  still on its way can then mark the new worker as ready, or close it.
- A line over 64 KiB from an editor is accepted when its end arrives in the same read turn. The Pixel renderer closes the
  connection.
- `page.eval` and `worker.eval` without a script fail, but leave an entry in the table of waiting calls.
- `page.load` without a URL fails, but holds the frames for up to 3 seconds.
- A worker whose script fails gets two answers to its `worker.open`. The shim drops the second.

Debugging:

- `--bridge-selftest` on a file that does not exist creates a folder of that name.
- `--asset` with a number it cannot read prints asset 0, `engine.js`.
- The `frame` line of the performance log says `uploads=1` for a diff frame that sent no rows.
- After a scroll that needs too many bands, the copy of the pixels that `TMDR_VERIFY_BANDS` and `TMDR_DEBUG_FRAMES` use
  keeps an image that the band model has dropped.
