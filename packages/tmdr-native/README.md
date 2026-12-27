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

## Package for npm

```sh
pnpm pack:native
```

This builds the binary and packs it as `terminal-markdown-render-darwin-arm64`, in `packages/tmdr-native/build/`. It publishes nothing, and
it leaves `packages/tmdr-native/build/tmdr` alone. The package's name, version and platform are in `packages/tmdr-native/npm/package.json`.

terminal-markdown-render lists that package as an optional dependency, and `src/bin.ts` runs its binary for
`--renderer native`. The range `^0.1.0` takes 0.1.x, so a fix to the binary needs no release of the main package.

**Publish the native package first.** Until it is on npm, its name is free for anyone to take, and an install of a main
package that lists it would run their code. After the first publish, run `pnpm install` and commit the lockfile.

## Test

```sh
pnpm typecheck
pnpm vitest run test/unit
(cd native && blood test)
packages/tmdr-native/build/tmdr --bridge-selftest README.md
pnpm test:native
node scripts/rex-check.mjs [--clean-env]
```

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
- An animated GIF moves only when a frame is taken for another reason. Scrolling shows the frame of it that was
  current when its rows were taken, which the frame 100 ms after the last change replaces. The watch rectangles of DESIGN.md section 6.1 are not written.
- Inside tmux every frame is one whole image: the band presenter needs pixel offsets, which placeholders lack.
- There is no shared-process mode. `TERMINAL_MARKDOWN_RENDER_SHARE=1`, which makes the Node CLI reuse one running
  Electron process, does nothing here: every run starts its own process.
- Inside tmux, two previews in one tmux session can pick the same image id (one of 240, from the process id).
  Placeholder rows past the 297th are not drawn.
- Splits in kitty, Ghostty, iTerm2, cmux, herdr, tty7, supacode and thurm run the same commands as the Node CLI, but
  they were checked only against stand-in programs that record their arguments. None of those terminals ran them.
- When a terminal's command line answers something that is not JSON, the message names the problem but not always
  the same way JavaScript's `JSON.parse` does, and a missing field reads as empty where JavaScript would throw.
- Only macOS is built. There is no Linux build. DESIGN.md section 9 describes the boundary for one with WPE WebKit.
- No workflow builds or publishes the native package. The release workflow runs on Linux and publishes only the main
  package.
- The native package has no notices for the code built into the binary, such as Mermaid and KaTeX. It needs them before
  it is published.
