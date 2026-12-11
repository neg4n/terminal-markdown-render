# terminal-markdown-render

> [!CAUTION]
> Experimental stage of the development. Expect breaking releases during project's movement towards stable state (soon). 

Previews a Markdown file as rendered HTML inside a terminal pane. The preview reloads when the file changes, uses the terminal's colors and highlights code blocks.

## Features

- **Real Chromium rendering.** Actual HTML and CSS, drawn in your terminal as pixels.
- **No heavy machinery.** Just simple CLI.
- **Clickable links.** A link to another `.md` file opens in the preview, a web link opens in your default browser, and a link to any other local file shows it in your file manager.
- **Every language highlighted.** One tiny GPU model, [gpu-lexer](https://github.com/vercel-labs/gpu-lexer) by [Vercel Labs][vercel-labs], no grammars.
- **GitHub alerts.** `> [!NOTE]` and others render as real UI callouts.
- **Always up to date.** Save the file, see the change instantly.
- **Integrations**
    - **Scrolls with Neovim.** The bundled plugin keeps Neovim and the preview at the same line, both ways.
    - **Made with [Rex][rex] in mind.** .. also works in Ghostty, kitty and WezTerm!
- **Built on the Kitty graphics protocol.** No terminal plugins needed.

## Install

Try it without installing:

```sh
npx terminal-markdown-render README.md
```

Or install it globally:

```sh
npm install -g terminal-markdown-render
```

Either way, the first install downloads a patched Electron runtime for `@zenbu-labs/pixel`, about 260 MB unpacked. pnpm blocks dependency install scripts by default, so with pnpm run `pnpm add -g --allow-build=@zenbu-labs/pixel terminal-markdown-render`.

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

Without `--split` the preview takes over the current pane. With `--split right|left|down|up` it opens in a new pane next to the current one. It also opens a new pane when stdout is not a terminal, for example when a coding agent runs the command. `--size` sets the new pane's share of the split, from 0.2 to 0.95. In a terminal it needs `--split`, since without it there is no new pane to size.

The file named on the command line renders as Markdown whatever its extension. Relative links to other Markdown files (`.md`, `.markdown`, `.mdown`, `.mkdn`, `.mkd`, `.mdx`) open in the preview, and relative images load from disk. Web links open in the system browser, `mailto:` links in the mail app, and links to other local files are revealed in the file manager. A root-relative link or image such as `/LICENSE` points at the repository root, as on GitHub, when no such path exists from the filesystem root.

Coding agents can run `terminal-markdown-render --skill` to print a guide on how to use the previewer. The same guide is in [`skills/terminal-markdown-render/SKILL.md`](skills/terminal-markdown-render/SKILL.md).

## Neovim

The repository is also a Neovim plugin. It opens previews from Neovim and keeps the scroll position of every window in sync with the previews of the same file, both ways. It needs no `setup()` call.

```lua
-- lazy.nvim
{ "neg4n/terminal-markdown-render" }
```

```lua
-- Neovim 0.12, built in
vim.pack.add({ "https://github.com/neg4n/terminal-markdown-render" })
```

`:TerminalMarkdownRender [right|left|down|up]` previews the current file in a new pane next to Neovim.

| Option | Default | |
| --- | --- | --- |
| `cmd` | `{ "terminal-markdown-render" }` if it is on `PATH`, else `{ "npx", "--yes", "terminal-markdown-render" }` | How to run the previewer |
| `split` | `"right"` | Where `:TerminalMarkdownRender` opens the pane |
| `sync` | `true` | Sync scrolling with the previews |

Pass options with `require("terminal-markdown-render").setup({ split = "down" })`. The plugin needs `terminal-markdown-render` 0.2.0 or newer.

## Keys

- `q` or `ctrl+c` quits.

## How it works

[marked](https://marked.js.org) turns the Markdown into HTML with GitHub-style heading ids and renders `> [!NOTE]`-style blockquotes as alerts. [`@zenbu-labs/pixel`](https://www.npmjs.com/package/@zenbu-labs/pixel) loads that HTML in an offscreen Chromium page through a custom `md://` protocol and draws the page into the terminal with the Kitty graphics protocol. A polling file watcher reloads the page on every save. Each top-level block carries an HTML comment with its source line, so the preview can work out the line at its top and scroll to any line. Every preview listens on a Unix socket in `~/.local/state/terminal-markdown-render/` (or under `$XDG_STATE_HOME`) and speaks JSON lines: `{"file"}` names the file it shows, and `{"file", "line"}`, in either direction, names the source line at the top of a view of that file. The Neovim plugin connects to every preview and scrolls only the windows that show the same file; any editor could do the same. Code blocks that name a language are colored by [gpu-lexer](https://github.com/vercel-labs/gpu-lexer), one small model for every language, which runs on WebGPU in a hidden Chromium window before the page is served. Without WebGPU the code shows uncolored. `--split` asks the terminal for a new pane through pixel's terminal scripting, which supports Rex, tmux, Kitty, Ghostty, WezTerm, iTerm2 and others.

## Embedded code

The alert icons in `src/alerts.ts` are [Octicons](https://github.com/primer/octicons) by GitHub (MIT).

Built on [terminal-browser](https://github.com/zenbu-labs/terminal-browser) and its `pixel` library.

[Rex]: https://superlogical.com/rex
[vercel-labs]: https://vercel.com/labs
