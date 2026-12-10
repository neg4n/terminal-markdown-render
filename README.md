# terminal-markdown-render

> [!CAUTION]
> this library is experimental

Previews a Markdown file as rendered HTML inside a terminal pane. The preview reloads when the file changes, uses the terminal's colors and highlights code blocks.

## Features

- **Real Chromium rendering.** Actual HTML and CSS, drawn in your terminal as pixels.
- **Links that behave.** Markdown opens in the preview, the web opens in your browser.
- **Every language highlighted.** One tiny GPU model, [gpu-lexer](https://github.com/vercel-labs/gpu-lexer) by vercel-labs, no grammars.
- **GitHub alerts.** `> [!NOTE]` and friends render as real callouts.
- **Always up to date.** Save the file, see the change.
- **Built on the Kitty graphics protocol.** No terminal plugins needed.
- **Made for Rex.** Also at home in Ghostty, kitty and WezTerm.

## Install

```sh
npm install -g terminal-markdown-render
```

The install downloads a patched Electron runtime for `@zenbu-labs/pixel`, about 260 MB unpacked. pnpm blocks dependency install scripts by default, so with pnpm run `pnpm add -g --allow-build=@zenbu-labs/pixel terminal-markdown-render`.

The preview needs a terminal with the Kitty graphics protocol, such as Rex, Kitty or Ghostty.

To run from a checkout:

```sh
pnpm install
node dist/cli.js README.md --split right
```

## Usage

```sh
terminal-markdown-render README.md
terminal-markdown-render README.md --split right
terminal-markdown-render README.md --split down --size 0.4
```

Without `--split` the preview takes over the current pane. With `--split right|left|down|up` it opens in a new pane next to the current one. It also opens a new pane when stdout is not a terminal, for example when a coding agent runs the command. `--size` sets the new pane's share of the split, from 0.2 to 0.95.

Relative links to other `.md` files open in the preview, and relative images load from disk. Web links open in the system browser, `mailto:` links in the mail app, and links to other local files are revealed in the file manager.

## Keys

- `q` or `ctrl+c` quits.

## How it works

[marked](https://marked.js.org) turns the Markdown into HTML with GitHub-style heading ids, and an embedded copy of [marked-github-markdown-alerts](https://github.com/neg4n/marked-github-markdown-alerts) turns `> [!NOTE]`-style blockquotes into alerts. [`@zenbu-labs/pixel`](https://www.npmjs.com/package/@zenbu-labs/pixel) loads that HTML in an offscreen Chromium page through a custom `md://` protocol and draws the page into the terminal with the Kitty graphics protocol. A polling file watcher reloads the page on every save. Code blocks that name a language are colored by [gpu-lexer](https://github.com/vercel-labs/gpu-lexer), one small model for every language, which runs on WebGPU in a hidden Chromium window before the page is served. Without WebGPU the code shows uncolored. Two small LRU caches keep the colored HTML of each code block and each finished page, so a save only sends changed blocks to the GPU and going back to a page needs one `stat` call. `--split` asks the terminal for a new pane through pixel's terminal scripting, which supports Rex, tmux, Kitty, Ghostty, WezTerm, iTerm2 and others.

## Embedded code

`src/flru.ts` is [flru](https://github.com/lukeed/flru) by Luke Edwards (MIT), and the alert icons in `src/alerts.ts` are [Octicons](https://github.com/primer/octicons) by GitHub (MIT). `src/marked-github-markdown-alerts.ts` is [marked-github-markdown-alerts](https://github.com/neg4n/marked-github-markdown-alerts) 1.0.0 (MIT), embedded until the package is on npm.

Built on [terminal-browser](https://github.com/zenbu-labs/terminal-browser) and its `pixel` library.
