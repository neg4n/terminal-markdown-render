# terminal-markdown-render

Previews a Markdown file as rendered HTML inside a terminal pane. The preview reloads when the file changes and uses the terminal's colors.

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

Relative links to other `.md` files open in the preview, and relative images load from disk.

## Keys

- `q` or `ctrl+c` quits.

## How it works

[marked](https://marked.js.org) turns the Markdown into HTML with GitHub-style heading ids. [`@zenbu-labs/pixel`](https://www.npmjs.com/package/@zenbu-labs/pixel) loads that HTML in an offscreen Chromium page through a custom `md://` protocol and draws the page into the terminal with the Kitty graphics protocol. A polling file watcher reloads the page on every save. `--split` asks the terminal for a new pane through pixel's terminal scripting, which supports Rex, tmux, Kitty, Ghostty, WezTerm, iTerm2 and others.

Built on [terminal-browser](https://github.com/zenbu-labs/terminal-browser) and its `pixel` library.
