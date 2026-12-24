# terminal-markdown-render

<!-- promat:spec:badges top
config|style=flat-square
npm-downloads|package=terminal-markdown-render|period=year
github-license|repository=neg4n/terminal-markdown-render
coverage|repository=neg4n/terminal-markdown-render
tech-stack|name="typescript, electron, webgpu"|href=#how-it-works
-->
<!-- promat:begin:badges top -->

<a href="https://www.npmjs.com/package/terminal-markdown-render"><picture><source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/npm/dy/terminal-markdown-render?style=flat-square&color=f5f5f5&labelColor=e5e5e5" /><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/npm/dy/terminal-markdown-render?style=flat-square&color=111111&labelColor=050505" /><img alt="Yearly npm downloads for the terminal-markdown-render library" src="https://img.shields.io/npm/dy/terminal-markdown-render?style=flat-square&color=111111&labelColor=050505" /></picture></a> <a href="https://github.com/neg4n/terminal-markdown-render/blob/HEAD/LICENSE"><picture><source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/github/license/neg4n/terminal-markdown-render?style=flat-square&color=f5f5f5&labelColor=e5e5e5&label=license&logo=github&logoColor=111111" /><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/license/neg4n/terminal-markdown-render?style=flat-square&color=111111&labelColor=050505&label=license&logo=github&logoColor=f5f5f5" /><img alt="License information for neg4n/terminal-markdown-render" src="https://img.shields.io/github/license/neg4n/terminal-markdown-render?style=flat-square&color=111111&labelColor=050505&label=license&logo=github&logoColor=f5f5f5" /></picture></a> <a href="https://github.com/neg4n/terminal-markdown-render/blob/badges/coverage.json"><picture><source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/badge/dynamic/json?style=flat-square&color=f5f5f5&labelColor=e5e5e5&label=coverage&url=https%3A%2F%2Fraw.githubusercontent.com%2Fneg4n%2Fterminal-markdown-render%2Fbadges%2Fcoverage.json&query=%24.lines&suffix=%25" /><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/dynamic/json?style=flat-square&color=111111&labelColor=050505&label=coverage&url=https%3A%2F%2Fraw.githubusercontent.com%2Fneg4n%2Fterminal-markdown-render%2Fbadges%2Fcoverage.json&query=%24.lines&suffix=%25" /><img alt="Test coverage for neg4n/terminal-markdown-render" src="https://img.shields.io/badge/dynamic/json?style=flat-square&color=111111&labelColor=050505&label=coverage&url=https%3A%2F%2Fraw.githubusercontent.com%2Fneg4n%2Fterminal-markdown-render%2Fbadges%2Fcoverage.json&query=%24.lines&suffix=%25" /></picture></a> <a href="#how-it-works"><picture><source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/badge/stack-typescript%2C%20electron%2C%20webgpu-111111?style=flat-square&color=f5f5f5&labelColor=e5e5e5&label=stack&message=typescript%2C+electron%2C+webgpu" /><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/stack-typescript%2C%20electron%2C%20webgpu-111111?style=flat-square&color=111111&labelColor=050505&label=stack&message=typescript%2C+electron%2C+webgpu" /><img alt="typescript, electron, webgpu in the tech stack" src="https://img.shields.io/badge/stack-typescript%2C%20electron%2C%20webgpu-111111?style=flat-square&color=111111&labelColor=050505&label=stack&message=typescript%2C+electron%2C+webgpu" /></picture></a>

<!-- promat:end:badges top -->

Preview Markdown the way GitHub shows it, in a terminal pane next to your editor. Save the file and only the blocks you changed are redrawn, so you keep your scroll position and open sections stay open. 

```sh
npx terminal-markdown-render README.md
```

## Features

<a href=".github/assets/release-1.0.mp4"><img src=".github/assets/release-1.0.gif" alt="A 33 second tour of terminal-markdown-render 1.0. One command opens the preview in a pane, Neovim opens it next to the buffer, saves update it in place, the page controls work as on GitHub, and Neovim and the preview scroll together." width="340" align="right"></a>

- **It looks like GitHub.** A real Chromium page, drawn in your terminal as pixels, renders what a README on GitHub renders: alerts, math, Mermaid diagrams, footnotes, front matter, emoji shortcodes, tables, task lists and colored `diff` blocks. Headings get GitHub's anchors, so a link that works on GitHub works here. Raw HTML keeps only the tags and attributes GitHub keeps, so `<details>`, `<kbd>`, `<picture>` and centered images look as they do there.
- **Saves update in place.** Only the changed blocks of the page are replaced. Code blocks, formulas and diagrams that did not change keep their rendering instead of being drawn again.
- **Every language highlighted.** One small GPU model, [gpu-lexer](https://github.com/vercel-labs/gpu-lexer) by [Vercel Labs][vercel-labs], colors all code blocks of a document in one pass, with no grammars. The page shows first and the colors follow.
- **Scrolls with Neovim.** The bundled plugin keeps Neovim and the preview on the same line, in both directions.
- **Page controls.** An outline button stays in the top right corner while you scroll. It opens the headings, indented by level, with the section you are reading marked. With eight or more headings, a field at the top of the outline filters them by name. Each heading has a link icon and each code block a copy button.
- **A way back.** `ctrl+o` returns to the document or heading a link took you from, and `ctrl+i` goes forward again, like Neovim's jump list. Once you follow a link to a second document, a row of tabs at the top shows the documents you came through. Click one to go back to it.

> [!NOTE]
> Ready for coding agents: `terminal-markdown-render --skill` prints a usage guide that matches the installed version.

## Attention to detail

- **Your terminal's colors.** The page takes its background, text and accent colors from the terminal and follows a switch between light and dark. Diagrams are drawn for the theme in use, and images marked `#gh-dark-mode-only` or `#gh-light-mode-only` show only in theirs.
- **Safe with files you did not write.** No script from a document runs. Links and images lose `javascript:`, `vbscript:` and `data:` URLs, and a document cannot restyle the page or put anything outside its own container.
- **Every way of saving.** A plain overwrite, a temporary file renamed over the original, `sed -i`, an append and a retargeted symlink all show, in 4 to 21 ms when measured on Linux.
- **Dollar amounts stay text.** Math is typeset with [KaTeX](https://katex.org), but `$5 and $10` is not a formula.
- **A reason when it cannot show a file.** A missing file, a directory, a file without read permission or a file over 32 MiB gets a page that names it and says why.
- **Limits in place of freezes.** A code block over 100,000 characters shows uncolored. A formula over 10,000 characters or a diagram over 50,000 shows as its source, and so do the formulas after the first 8 MB of typeset math in a document. A document nested more than 100 levels deep gets a notice.
- **Odd files.** Any extension renders as Markdown. A byte-order mark is skipped, and UTF-16 with a byte-order mark is read as text.
- **No leftovers.** The preview quits when its command is killed, even with `kill -9`.
- **Fuzzed.** 1.5 million generated documents went through the renderer in two fuzzing runs. The [issues](https://github.com/neg4n/terminal-markdown-render/issues) list what is still open.

## Install

<!-- promat:spec:install install
config|from=package.json|global=true|managers="npm pnpm yarn bun"|allowBuild=@zenbu-labs/pixel
-->
<!-- promat:begin:install install -->

```sh
npm install -g --allow-scripts=@zenbu-labs/pixel terminal-markdown-render
```

<details>
<summary>pnpm, yarn, bun</summary>

```sh
pnpm add -g --allow-build=@zenbu-labs/pixel terminal-markdown-render
```

```sh
yarn global add terminal-markdown-render
```

```sh
bun add -g terminal-markdown-render
```

</details>

<!-- promat:end:install install -->

The first install downloads a patched Electron runtime for `@zenbu-labs/pixel`, about 260 MB unpacked. npm 12 and pnpm skip the install scripts of dependencies unless they are allowed, so their commands allow that one. When an install skips it anyway, as bun does, the first run prints the command that downloads the runtime and offers to run it.

It runs on macOS and Linux, on x64 and arm64, in a terminal with the Kitty graphics protocol. It is made with [Rex][rex] in mind and also works in kitty, Ghostty and WezTerm, with no terminal plugin.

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

`tmdr` is a shorter name for the same command, so `tmdr README.md` does the same thing. The global install adds both.

The [`tmdr` package](packages/tmdr) on npm is ours too. It holds the name so that nobody else can publish other code under it, and it only installs terminal-markdown-render. Install terminal-markdown-render itself, which already gives you both commands.

Without `--split` the preview takes over the current pane. With `--split right|left|down|up` it opens in a new pane next to the current one. It also opens a new pane when stdout is not a terminal, for example when a coding agent runs the command. `--size` sets the new pane's share of the split, from 0.2 to 0.95. In a terminal it needs `--split`, since without it there is no new pane to size.

The file named on the command line renders as Markdown whatever its extension. Relative links to other Markdown files (`.md`, `.markdown`, `.mdown`, `.mkdn`, `.mkd`, `.mdx`) open in the preview, and relative images load from disk. Web links open in your default browser, `mailto:` links in the mail app, and links to other local files are revealed in the file manager. A root-relative link or image such as `/LICENSE` points at the repository root, as on GitHub, when no such path exists from the filesystem root.

Coding agents can run `terminal-markdown-render --skill` to print a guide on how to use the previewer. The same guide is in [`skills/terminal-markdown-render/SKILL.md`](skills/terminal-markdown-render/SKILL.md).

### Keys

| Key | Action |
| --- | --- |
| `q` or `ctrl+c` | Quit. While the outline's filter field has focus, `q` types into it. |
| `ctrl+o`, `alt+left` or `ctrl+[` | Go back to the document or heading you came from. |
| `ctrl+i`, `alt+right` or `ctrl+]` | Go forward again. |

`ctrl+o` and `ctrl+i` step through the places links took you, one at a time, like Neovim's jump list. `alt+left` and `alt+right` do the same, as in a browser, except while the outline's filter field has focus, where they move the caret. A link to a heading in the same document is a step too. Each place opens where you left it. If Neovim shows the file, the preview goes to Neovim's line instead.

`ctrl+i` and `ctrl+[` need a terminal that tells them apart from `tab` and `escape` through the Kitty keyboard protocol, such as Kitty or Rex. In other terminals, use `alt+right` or follow the link again to go forward, and `ctrl+o` or `alt+left` to go back.

## Share one process between previews

Each preview starts its own Electron process. Previews started with `TERMINAL_MARKDOWN_RENDER_SHARE=1` share one background process instead, so a further preview appears sooner and uses less memory.

```sh
export TERMINAL_MARKDOWN_RENDER_SHARE=1
```

On one Linux machine, a second preview of the same document appeared in 0.43 to 0.52 s instead of 0.92 to 0.94 s, and the two previews together used about 840 MB instead of about 1010 MB. [Performance](docs/performance.md) has the measurements.

Sharing is opt-in for now. The first shared preview starts the background process, and the process exits 30 seconds after its last preview closes. If anything goes wrong, for example the background process cannot start or stops while a preview is open, the preview runs in its own process, as it does without the variable.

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

| Option | Default | What it sets |
| --- | --- | --- |
| `cmd` | `{ "terminal-markdown-render" }` if it is on `PATH`, else `{ "npx", "--yes", "terminal-markdown-render" }` | How to run the previewer |
| `split` | `"right"` | Where `:TerminalMarkdownRender` opens the pane |
| `sync` | `true` | Sync scrolling with the previews |

Pass options with `require("terminal-markdown-render").setup({ split = "down" })`. The plugin needs `terminal-markdown-render` 0.2.0 or newer.

## Connect another editor

Any editor can scroll with the preview the way the Neovim plugin does. Every preview listens on a Unix socket named `<pid>.sock` in `$XDG_STATE_HOME/terminal-markdown-render/`, or in `~/.local/state/terminal-markdown-render/` when `XDG_STATE_HOME` is not set. It speaks JSON, one object per line:

- `{"file": "/path/to/README.md"}` comes from the preview when you connect and when it opens another file. It names the file the preview shows.
- `{"file": "/path/to/README.md", "line": 42}` comes from the preview when the reader scrolls it. It names the source line now at the top.
- Send the same `{"file", "line"}` message to scroll the preview so that line is at its top. A preview ignores a message for a file it does not show.

Paths are absolute, with symlinks resolved. Lines count from 1.

## How it works

[marked](https://marked.js.org) turns the Markdown into HTML with GitHub-style heading ids, alerts, footnotes and math, and an allow-list filters raw HTML. [`@zenbu-labs/pixel`](https://www.npmjs.com/package/@zenbu-labs/pixel) loads that HTML in an offscreen Chromium page through a custom `md://` protocol and draws the page into the terminal with the Kitty graphics protocol. The page's content security policy allows no scripts, so a document cannot run any.

The preview watches the file's folder for changes and also checks the file every 100 ms, for systems that report no file events. On a save it renders the file again, compares the result with the page on screen block by block and replaces only the blocks that changed. A change that cannot be applied that way, such as the first formula of a document, reloads the page.

Each top-level block carries an HTML comment with its source line. From those the preview works out the line at its top and can scroll to any line, which is what scroll sync uses.

Code blocks that name a language are colored by [gpu-lexer](https://github.com/vercel-labs/gpu-lexer), one small model for every language, which runs on WebGPU in a hidden Chromium window. The page is shown first and the colors are added when the model answers. Without WebGPU the code shows uncolored. [Mermaid](https://mermaid.js.org) draws diagrams in a second hidden window, and the preview embeds each one as an image. [KaTeX](https://katex.org) typesets math while the page is rendered.

`--split` asks the terminal for a new pane through pixel's terminal scripting, which supports Rex, tmux, kitty, Ghostty, WezTerm, iTerm2 and others.

[Performance](docs/performance.md) explains what made scrolling hitch, how the preview avoids it, and what the numbers are.

## Credits

The alert icons in `src/alerts.ts` are [Octicons](https://github.com/primer/octicons) by GitHub (MIT).

Built on [terminal-browser](https://github.com/zenbu-labs/terminal-browser) and its `pixel` library.

Code is highlighted by [gpu-lexer](https://github.com/vercel-labs/gpu-lexer) from [Vercel Labs][vercel-labs].

## Contributors

<!-- promat:spec:contributors people
config|repository=neg4n/terminal-markdown-render
-->
<!-- promat:begin:contributors people -->

[![Contributors to neg4n/terminal-markdown-render](https://contrib.rocks/image?repo=neg4n%2Fterminal-markdown-render)](https://github.com/neg4n/terminal-markdown-render/graphs/contributors)

<!-- promat:end:contributors people -->

## License

<!-- promat:spec:license legal
config|license=MIT|holder="Igor Klepacki, trading as Enfour Digital"|since=2026
-->
<!-- promat:begin:license legal -->

Released under the [MIT](LICENSE) license. Copyright © 2026 Igor Klepacki, trading as Enfour Digital.

<!-- promat:end:license legal -->

[Rex]: https://superlogical.com/rex
[vercel-labs]: https://vercel.com/labs
