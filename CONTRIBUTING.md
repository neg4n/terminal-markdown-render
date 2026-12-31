# Contributing

## Layout

The repository is a pnpm workspace. The root is the `terminal-markdown-render` package: the launcher (`src/bin.ts`), the Pixel renderer, and the TypeScript both renderers use. [`packages/tmdr-native`](packages/tmdr-native/README.md) is the native renderer, written in Rust, with one npm package per system in its `npm/` folder. A changeset names the package it is for, and each has its own version.

## Testing

`pnpm test` runs the unit tests with [Vitest](https://vitest.dev). `pnpm test:watch` runs them again on every save, and `pnpm test:coverage` writes a coverage report to `coverage/`.

`pnpm test:e2e` builds the package and runs the end-to-end tests in `test/e2e/` with [e2e](https://e2e.com). They start the real app on pixel's patched Electron, which `pnpm electron` downloads once, and act on the page as a reader would: they find headings, links and buttons by role and click them.

```sh
pnpm test:e2e                         # every test
pnpm test:e2e links                   # one file
pnpm test:e2e --grep "ctrl\+o"        # tests whose name matches
pnpm test:e2e --exclude-tag visual    # skip the screenshot tests
```

A failed test leaves a trace in `.e2e/results/<test>/trace.md`: each step, what the app logged, and the page as it was when the test failed, with a screenshot.

### Screenshots

The `visual` tests compare the page with PNGs in `test/e2e/rendering.e2e.ts-snapshots/`, one per platform. When the page changes on purpose, write new ones, look at them, and commit them:

```sh
pnpm test:e2e:update --tag visual
```

On a Mac that writes the macOS files. The Linux files must come from CI's runner, because its fonts and GPU differ from a laptop's. To make them:

1. Run the E2E workflow by hand with **Write the Linux screenshot baselines and upload them** ticked.
2. Download its `screenshots` artifact into `test/e2e/rendering.e2e.ts-snapshots/`.
3. Look at the images and commit them.

Until the Linux files are committed, CI skips the `visual` tests.

### The fake terminal

The app draws into a terminal. In these tests the terminal is the test itself (`test/e2e/support/terminal.ts`):

- pixel writes to a Unix socket named by `PIXEL_TERMINAL_STREAM` instead of a tty. The test listens on it.
- It answers pixel's startup questions the same way every run: the colors (dark or light, which picks the page's theme), the cell size, the Kitty keyboard protocol (or none), and graphics support.
- `press('ctrl+o')` sends the bytes a real terminal sends for that key, in the Kitty protocol or the legacy one.
- It decodes the Kitty graphics frames pixel draws, so a test can read a frame's size and pixels, and it keeps the window title.
- `resize(cols, rows)` reports the new size in band, as a terminal does.

The `preview` fixture writes documents to a temp directory and opens one in the app through e2e's Electron engine, which gives tests the page itself. Shared previews need a terminal device, so the `shared` fixture runs the real CLI in a pseudo-terminal that the same fake terminal reads.

Tests wait with `expect` and `expect.poll`, never with a fixed sleep, and each test starts its own app in its own directory.
