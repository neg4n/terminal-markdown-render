# terminal-markdown-render

> [!CAUTION]
> Experimental stage of the development. Expect breaking releases during project's movement towards stable state (soon). 

Previews a Markdown file as rendered HTML inside a terminal pane. The preview follows the file as you save it, uses the terminal's colors and renders what GitHub renders: alerts, math, diagrams, footnotes and highlighted code.

## Features

- **Real Chromium rendering.** Actual HTML and CSS, drawn in your terminal as pixels.
- **No heavy machinery.** Just simple CLI.
- **Updates in place.** Save the file and only the blocks that changed are replaced. The scroll position stays where it was and open sections stay open. A save of a 42 KB README shows in about 17 ms on a laptop from 2017 ([how it was measured](docs/benchmarks.md)).
- **Every language highlighted.** One tiny GPU model, [gpu-lexer](https://github.com/vercel-labs/gpu-lexer) by [Vercel Labs][vercel-labs], no grammars. All code blocks of a document are colored in one pass, and the page shows before the colors are ready.
- **GitHub's Markdown.** What a README uses on GitHub renders here too.
    - **Alerts.** `> [!NOTE]` and others render as real UI callouts.
    - **Math.** `$…$`, `$$` blocks and `math` code blocks are typeset with [KaTeX](https://katex.org). Dollar amounts such as `$5 and $10` stay text.
    - **Mermaid diagrams.** A `mermaid` code block shows as a diagram in the terminal's light or dark theme.
    - **Footnotes**, numbered and linked both ways.
    - **Front matter** as a table of its keys and values.
    - **Emoji shortcodes** such as `:tada:`, with GitHub's names.
    - **Tables, task lists and `diff` blocks** with added and removed lines in color.
- **Page controls.** A link icon next to each heading, a copy button on each code block and an outline menu of the headings.
- **Clickable links.** A link to another `.md` file opens in the preview, a web link opens in your default browser, and a link to any other local file shows it in your file manager.
- **Integrations**
    - **Scrolls with Neovim.** The bundled plugin keeps Neovim and the preview at the same line, both ways.
    - **Made with [Rex][rex] in mind.** .. also works in Ghostty, kitty and WezTerm!
    - **Ready for coding agents.** `terminal-markdown-render --skill` prints a usage guide that matches the installed version.
- **Built on the Kitty graphics protocol.** No terminal plugins needed.

## Attention to detail

- **Your terminal's colors.** The page takes its background, text and accent colors from the terminal and follows a switch between light and dark. Diagrams are drawn for the theme in use, and images marked `#gh-dark-mode-only` or `#gh-light-mode-only` show only in theirs.
- **The same anchors as GitHub.** Headings get GitHub's ids, also for duplicates, emoji, punctuation and inline HTML, so a link that works on GitHub works in the preview.
- **Raw HTML as GitHub treats it.** The preview keeps the tags and attributes GitHub keeps and drops the rest. `<details>`, `<kbd>`, `<picture>` and aligned images look as they do on GitHub.
- **Safe with files you did not write.** No script from a document runs. Links and images lose `javascript:`, `vbscript:` and `data:` URLs, and a document cannot restyle the page or put anything outside its own container.
- **Every way of saving.** A plain overwrite, a temporary file renamed over the original, `sed -i`, an append and a retargeted symlink all show, in 4 to 21 ms when measured on Linux.
- **A reason when it cannot show a file.** A missing file, a directory, a file without read permission or a file over 32 MiB gets a page that names it and says why.
- **Limits in place of freezes.** A code block over 100,000 characters shows uncolored. A formula over 10,000 characters or a diagram over 50,000 shows as its source. A document nested more than 100 levels deep gets a notice.
- **Work that is not repeated.** Code blocks, formulas and diagrams that did not change between saves keep their rendering.
- **Odd files.** Any extension renders as Markdown. A byte-order mark is skipped, and UTF-16 with a byte-order mark is read as text.
- **No leftovers.** The preview quits when its command is killed, even with `kill -9`.
- **Fuzzed.** 1.5 million generated documents went through the renderer in two fuzzing runs. The [benchmarks](docs/benchmarks.md) list what was measured, and the [issues](https://github.com/neg4n/terminal-markdown-render/issues) list what is still open.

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

[marked](https://marked.js.org) turns the Markdown into HTML with GitHub-style heading ids, alerts, footnotes and math, and an allow-list filters raw HTML. [`@zenbu-labs/pixel`](https://www.npmjs.com/package/@zenbu-labs/pixel) loads that HTML in an offscreen Chromium page through a custom `md://` protocol and draws the page into the terminal with the Kitty graphics protocol. The page's content security policy allows no scripts, so a document cannot run any.

The preview watches the file's folder for changes and also checks the file every 100 ms, for systems that report no file events. On a save it renders the file again, compares the result with the page on screen block by block and replaces only the blocks that changed. A change that cannot be applied that way, such as the first formula of a document, reloads the page.

Each top-level block carries an HTML comment with its source line, so the preview can work out the line at its top and scroll to any line. Every preview listens on a Unix socket in `~/.local/state/terminal-markdown-render/` (or under `$XDG_STATE_HOME`) and speaks JSON lines: `{"file"}` names the file it shows, and `{"file", "line"}`, in either direction, names the source line at the top of a view of that file. The Neovim plugin connects to every preview and scrolls only the windows that show the same file; any editor could do the same.

Code blocks that name a language are colored by [gpu-lexer](https://github.com/vercel-labs/gpu-lexer), one small model for every language, which runs on WebGPU in a hidden Chromium window. The page is shown first and the colors are added when the model answers. Without WebGPU the code shows uncolored. [Mermaid](https://mermaid.js.org) draws diagrams in a second hidden window, and the preview embeds each one as an image. [KaTeX](https://katex.org) typesets math while the page is rendered.

`--split` asks the terminal for a new pane through pixel's terminal scripting, which supports Rex, tmux, Kitty, Ghostty, WezTerm, iTerm2 and others.

## Embedded code

The alert icons in `src/alerts.ts` are [Octicons](https://github.com/primer/octicons) by GitHub (MIT).

Built on [terminal-browser](https://github.com/zenbu-labs/terminal-browser) and its `pixel` library.

[Rex]: https://superlogical.com/rex
[vercel-labs]: https://vercel.com/labs
