# tmdr, native

This folder is a second build of terminal-markdown-render: one macOS binary that does what `tmdr` does today, without
Node or Electron. A small runtime written in Blood owns the terminal, the files and the processes. The TypeScript engine
from `src/engine/` runs inside a hidden WebKit view and renders the page, as the Electron app does. DESIGN.md explains
how the two parts work together.

## Build

You need Node and pnpm (for the engine bundle only) and the Blood toolchain in `~/.blood`.

```sh
pnpm install
pnpm build:native:bin
```

This writes the embedded files to `packages/tmdr-native/gen/` and the binary to `packages/tmdr-native/build/tmdr`. `pnpm build:native` writes only
the embedded files. To work on the Blood code:

```sh
export PATH=$HOME/.blood/bin:$PATH BLOOD_TOOLCHAIN_AUTO=1
cd native
blood check
blood test
blood build tmdr.main -o build/tmdr
```

## Run

```sh
packages/tmdr-native/build/tmdr README.md
packages/tmdr-native/build/tmdr README.md --split right --size 0.4
packages/tmdr-native/build/tmdr --skill
```

The options, the messages and the exit codes are the same as the Node CLI's (`tmdr -h`), except `--renderer`, which the npm
package's launcher reads and removes. The binary needs nothing at run
time but macOS: the engine, Mermaid, the lexer and the agent guidelines are inside it, and `otool -L` lists only system
libraries and frameworks. It runs with an empty environment, for example
`env -i PATH=/usr/bin:/bin HOME=$HOME TERM=xterm-kitty packages/tmdr-native/build/tmdr README.md`.

It draws in terminals with the Kitty graphics protocol: Ghostty, kitty, WezTerm and Rex. Inside tmux it draws through
tmux's passthrough with Kitty's Unicode placeholders, which needs `set -g allow-passthrough on`.

## Layout

| Path | What it is |
| --- | --- |
| `*.blood` | The runtime. The same code for every system. |
| `shim/` | `web.h` and `plat.h`, all that the Blood code knows about the system, and the C that every system shares. |
| `shim/macos/` | WebKit and AppKit behind those two headers. |
| `shim/linux/` | WPE WebKit behind them, without a window system. An experiment. |
| `npm/<system>/` | One npm package per system, such as `npm/darwin-arm64/` for `tmdr-native-darwin-arm64`, with its own version and changelog. Git has no binary. |
| `../../src/engine/` | The TypeScript that runs inside the binary. It is in the root's `src/` because it shares most of its code with the Pixel renderer. |

To build on Linux, install WPE WebKit 2.54 or later with its headers and bubblewrap (Arch: `pacman -S wpewebkit bubblewrap`, Debian unstable: `apt install libwpewebkit-2.0-dev libgles2 bubblewrap`), then run `node scripts/build-native.mjs` in the root and `blood build tmdr.main -o build/tmdr` here. DESIGN.md section 9 says how it works without Wayland or X11.

To release a system, for example `linux-x64`:

1. Write its folder in `shim/` against `web.h` and `plat.h`, and add its `Link` to `package.blood`. Linux has both.
2. Add `npm/linux-x64/` with a `package.json`, and what its binary starts with to `scripts/check-native-package.mjs`.
3. Add it to `TARGETS` in `src/native-binary.ts`, to the root's `optionalDependencies` as `workspace:^<version>`, and to the matrix in `.github/workflows/native.yml`.

## Package and publish

```sh
pnpm pack:native
```

This builds the binary, puts it with its licence notices into the `npm/` package of this machine's system, and writes the tarball to `build/`. It publishes nothing. From then on `node dist/bin.js --renderer native README.md` runs that binary. `build/tmdr` stays as it is.

The native packages are released apart from terminal-markdown-render. A changeset that names `tmdr-native-darwin-arm64` releases only that package, and the range `^0.1.0` in the main package takes every 0.1.x of it, so its users get the fix when they next install. A new minor version needs a release of the main package too.

The release workflow builds the binary on a macOS runner when a native package has a version that npm does not have. Every other release skips that job.

A failed build, Blood test or `--bridge-selftest` stops the release. A failed `pnpm test:native` does not, because those tests depend on the runner's speed. Run them on a Mac before a release.

Before the first release that includes a new native package, run `scripts/release.sh setup` once. It creates the package on npm. Until then the release stops before it publishes anything, so terminal-markdown-render cannot go out naming a package that somebody else could take.

## Test

```sh
pnpm typecheck
pnpm vitest run test/unit
(cd packages/tmdr-native && blood test)
packages/tmdr-native/build/tmdr --bridge-selftest README.md
pnpm test:native
node scripts/rex-check.mjs [--clean-env]
```

- `blood test` also runs the whole runtime against a simulated page and terminal (`sim_tests.blood`). The page answers in
  order and as slowly as the test says, and the test looks at the screen after every frame. One test makes up random
  scrolls, hovers and edits. To try more of them, run `blood test sim_tests.blood -k "whatever is done" --seeds 60`. A
  failure prints the steps and the command that repeats it. These tests say nothing about what WebKit draws.
- `--bridge-selftest` checks that the runtime and `src/engine/protocol.ts` list the same calls and events, then runs the
  engine-side checks.
- `pnpm test:native` runs the binary in a pseudo-terminal against the fake terminal of the e2e tests
  (`test/e2e/support/terminal.ts`). The tmux tests use the same fake terminal as the terminal outside tmux. One of them
  runs a real tmux when one is installed, and is skipped otherwise.
- `scripts/rex-check.mjs` opens the binary in a Rex tab and checks the page, scrolling, a link, a save, going back and
  quitting. `--clean-env` runs the binary with only `PATH=/usr/bin:/bin`, `HOME`, `TERM` and the check's own debug
  settings.

## Not done yet

- Only scrolling has been measured against the Electron app (DESIGN.md section 6.3). Start-up, hover and typing
  have no comparison. A key typed into the outline's filter takes 5 to 8 ms on README.md and 8 to 15 ms on DESIGN.md (one run each), most of it WebKit's layout of the list.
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
- Only macOS is released. Linux builds and passes the tests but has no npm package. DESIGN.md section 9 has the details.
- The native part of the release workflow has not run on GitHub yet.
