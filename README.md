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

Markdown as GitHub shows it, in a terminal pane next to your editor. It updates on every save without losing your place.

A small native program draws the page with the WebKit your system already has. Where it cannot run, the same command draws with Chromium instead, through [pixel](https://www.npmjs.com/package/@zenbu-labs/pixel). [How it draws](#how-it-draws) says which one you get. Code is colored by [gpu-lexer](https://github.com/vercel-labs/gpu-lexer) from [Vercel Labs][vercel-labs].

```sh
npx terminal-markdown-render README.md
```

## Features

<a href=".github/assets/release-1.0.mp4"><img src=".github/assets/release-1.0.gif" alt="A 33 second tour of terminal-markdown-render 1.0. One command opens the preview in a pane, Neovim opens it next to the buffer, saves update it in place, the page controls work as on GitHub, and Neovim and the preview scroll together." width="340" align="right"></a>

- **Looks like GitHub.** Alerts, math, Mermaid, footnotes, front matter, emoji, task lists, colored diffs, and GitHub's heading anchors and HTML rules.
- **Updates in place.** A save redraws only the blocks that changed. Your scroll position and open sections stay.
- **Every language highlighted.** One small GPU model, [gpu-lexer](https://github.com/vercel-labs/gpu-lexer), colors every code block with no grammars.
- **Scrolls with Neovim.** In both directions, through the bundled plugin.
- **Page controls.** An outline button in the corner, a filter for the headings, heading links and copy buttons.
- **A jump list.** `ctrl+o` and `ctrl+i` step back and forward through links, as in Neovim. From the second document on, tabs show the documents you came through.

> [!NOTE]
> Coding agents can run `terminal-markdown-render --skill` to print a usage guide that matches the installed version. The same guide is in [`skills/terminal-markdown-render/SKILL.md`](skills/terminal-markdown-render/SKILL.md).

## Edge cases it handles

- Takes your terminal's colors and follows its switch between light and dark. Images made for one theme switch with it, as on GitHub: `#gh-dark-mode-only`, `#gh-light-mode-only` and `<picture>` with `prefers-color-scheme`.
- Runs no scripts from a document, and drops `javascript:` and `data:` links.
- Catches every way of saving, including `sed -i` and a temporary file renamed over the original, in 4 to 21 ms.
- Leaves `$5 and $10` as text, not math.
- Says why when it can't show a file.
- Shows huge code blocks, formulas and diagrams plainly, so a big document never freezes it.
- Reads any extension, files with a byte-order mark, and UTF-16.
- Quits with its command, even on `kill -9`.
- Tested against 1.5 million fuzzed documents.

<details>
<summary>Exact limits</summary>

- A code block over 100,000 characters shows uncolored.
- A formula over 10,000 characters or a diagram over 50,000 shows as its source, and so do the formulas after the first 8 MB of typeset math in a document.
- A paragraph with more than 500 `*` and `_` shows them as written, without bold or italics.
- A document nested more than 100 levels deep gets a notice.
- A file over 32 MiB gets a page that says why it isn't shown.

</details>

## Install

<!-- promat:spec:install install
config|from=package.json|global=true|managers="npm pnpm yarn bun"
-->
<!-- promat:begin:install install -->

```sh
npm install -g terminal-markdown-render
```

<details>
<summary>pnpm, yarn, bun</summary>

```sh
pnpm add -g terminal-markdown-render
```

```sh
yarn global add terminal-markdown-render
```

```sh
bun add -g terminal-markdown-render
```

</details>

<!-- promat:end:install install -->

The preview needs a terminal with the Kitty graphics protocol. It is built for [Rex][rex] and also works in kitty, Ghostty and WezTerm, with no terminal plugin.

It needs Node.js 20 or later. On an Apple silicon Mac with macOS 15 or later there is nothing else to install. On Linux, [two system packages](#linux) give you the native renderer. Without them the first preview downloads Chromium, once. That download needs `unzip` and takes about 400 MB on disk. On a server or in WSL2, Chromium may also need some system libraries. If they are missing, the command lists them.

To run from a checkout:

```sh
pnpm install
node dist/bin.js README.md --split right
```

## Usage

```sh
terminal-markdown-render README.md
terminal-markdown-render README.md --split right
terminal-markdown-render README.md --split down --size 0.4
```

`tmdr` is a shorter name for the same command, so `tmdr README.md` does the same thing. The global install adds both.

Without `--split` the preview takes over the current pane. With `--split right|left|down|up` it opens in a new pane next to the current one. It also opens a new pane when stdout is not a terminal, for example when a coding agent runs the command. `--size` sets the new pane's share of the split, from 0.2 to 0.95. In a terminal it needs `--split`, since without it there is no new pane to size.

The file named on the command line renders as Markdown whatever its extension. Relative links to other Markdown files (`.md`, `.markdown`, `.mdown`, `.mkdn`, `.mkd`, `.mdx`) open in the preview, and relative images load from disk. Web links open in your default browser, `mailto:` links in the mail app, and links to other local files are revealed in the file manager. A root-relative link or image such as `/LICENSE` points at the repository root, as on GitHub, when no such path exists from the filesystem root.

### Keys

| Key | Action |
| --- | --- |
| `q` or `ctrl+c` | Quit. While the outline's filter field has focus, `q` types into it. |
| `ctrl+o`, `alt+left` or `ctrl+[` | Go back to the document or heading you came from. |
| `ctrl+i`, `alt+right` or `ctrl+]` | Go forward again. |

`ctrl+o` and `ctrl+i` step through the places links took you, one at a time, like Neovim's jump list. `alt+left` and `alt+right` do the same, as in a browser, except while the outline's filter field has focus, where they move the caret. A link to a heading in the same document is a step too. Each place opens where you left it. If Neovim shows the file, the preview goes to Neovim's line instead.

`ctrl+i` and `ctrl+[` need a terminal that tells them apart from `tab` and `escape` through the Kitty keyboard protocol, such as Kitty or Rex. In other terminals, use `alt+right` or follow the link again to go forward, and `ctrl+o` or `alt+left` to go back.

To copy, select text with the mouse and press `cmd+c` on a Mac or `ctrl+shift+c` on Linux. kitty on Linux keeps `ctrl+shift+c` for itself, so press `super+c` there. In WezTerm, press `alt+c`.

## How it draws

You always run the same command. It picks the renderer by itself:

| System | Draws with | What it needs |
| --- | --- | --- |
| macOS 15 or later on Apple silicon | WebKit | Nothing |
| Linux x64 with WPE WebKit 2.54 or later | WebKit | [Two system packages](#linux) |
| Any other macOS or Linux, x64 or arm64, WSL2 included | Chromium | A download of about 125 MB, once, on the first preview |
| Windows without WSL2 | Not supported yet | |

Both draw the same page, with the same keys, links, themes and scroll sync. The native renderer is one program with no Electron and no Node beside it. [Its README](packages/tmdr-native/README.md) explains how it works and lists what it does not do yet.

To choose for one run, pass `--renderer native` or `--renderer pixel`, which is Chromium. To choose for every run, set `TMDR_RENDERER` to one of the two names. A renderer you chose yourself is never replaced by the other one. When it cannot run, the command says why and exits.

### Linux

The native renderer uses your distribution's WPE WebKit, and bubblewrap to keep the page in a sandbox:

```sh
sudo pacman -S wpewebkit bubblewrap                      # Arch
sudo apt install libwpewebkit-2.0-1 libgles2 bubblewrap  # Debian testing and unstable
sudo zypper install libWPEWebKit-2_0-1 bubblewrap        # openSUSE Tumbleweed
```

Debian 13 has an older WPE WebKit, and Ubuntu and Fedora do not package it, so there the preview uses Chromium.

It draws the same under X11, Wayland and SSH. It was tested in kitty 0.51, Ghostty 1.4 and a WezTerm build of July 2026.

### Windows

Chromium support for Windows is [being written in pixel](https://github.com/zenbu-labs/terminal-browser/pull/205). Until pixel releases it, the command says that it cannot draw and exits. WSL2 runs the Linux version, but the terminal still has to support the Kitty graphics protocol. Windows Terminal does not.

## Share one process between previews

This is for the Chromium renderer. The native renderer ignores it.

Each preview starts its own Electron process. Previews started with `TERMINAL_MARKDOWN_RENDER_SHARE=1` share one background process instead, so a further preview appears sooner and uses less memory.

```sh
export TERMINAL_MARKDOWN_RENDER_SHARE=1
```

On one Linux machine, a second preview of the same document appeared in 0.43 to 0.52 s instead of 0.92 to 0.94 s, and the two previews together used about 840 MB instead of about 1010 MB. [Performance](docs/performance.md) has the measurements.

Sharing is opt-in. The first shared preview starts the background process, and the process exits 30 seconds after its last preview closes. If the background process cannot start, or stops while a preview is open, the preview runs in its own process, as it does without the variable.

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

## Rex

The repository is also a plugin for [Rex][rex] 1.1. It shows Markdown files in a block, which is a pane that Rex opens, moves and restores itself. It needs Rex 1.1.0-preview.4 or newer and `terminal-markdown-render` 1.4.0 or newer, [installed globally](#install).

```sh
git clone --depth 1 https://github.com/neg4n/terminal-markdown-render ~/.config/rex/plugins/terminal-markdown-render
```

```lua
-- ~/.config/rex/init.lua
require("plugins.terminal-markdown-render.rex").setup()
rex.bind("shift+cmd+m", "terminal_markdown_render")
```

Then run `rex config reload`. Where the preview draws with Chromium, open one file in a terminal first, with `terminal-markdown-render README.md`. That run downloads Chromium, which a block cannot do. There are three ways to open a file:

- `shift+cmd+m`, or whichever key you bind, lists the Markdown files in the focused pane's folder and opens the one you pick.
- **Preview Markdown File** in Rex's command palette does the same.
- Opening a `.md` file in Rex's file browser shows it in a block.

| Option | Default | What it sets |
| --- | --- | --- |
| `cmd` | `{ "terminal-markdown-render" }`, found on your login shell's `PATH` | How to run the previewer |
| `split` | `"right"` | Where the block opens: `right`, `left`, `down` or `up` |

Pass options with `setup({ split = "down" })`. A key can also carry its own file or direction:

```lua
rex.bind("ctrl+cmd+m", "terminal_markdown_render", { path = "/path/to/notes.md", split = "down" })
```

[Rex blocks](docs/rex.md) covers opening and scrolling a block from a script, its events and its limits.

## Connect another editor

Any editor can scroll with the preview the way the Neovim plugin does. Every preview listens on a Unix socket named `<pid>.sock` in `$XDG_STATE_HOME/terminal-markdown-render/`, or in `~/.local/state/terminal-markdown-render/` when `XDG_STATE_HOME` is not set. It speaks JSON, one object per line:

- `{"file": "/path/to/README.md"}` comes from the preview when you connect and when it opens another file. It names the file the preview shows.
- `{"file": "/path/to/README.md", "line": 42}` comes from the preview when the reader scrolls it. It names the source line now at the top.
- Send the same `{"file", "line"}` message to scroll the preview so that line is at its top. A preview ignores a message for a file it does not show.

Paths are absolute, with symlinks resolved. Lines count from 1.

## How it works

[marked](https://marked.js.org) turns the Markdown into HTML with GitHub-style heading ids, alerts, footnotes and math, and an allow-list filters raw HTML. The renderer loads that HTML in a page without a window, through a custom `md://` protocol, and draws the page into the terminal with the Kitty graphics protocol. The page's content security policy allows no scripts, so a document cannot run any.

The preview watches the file's folder for changes and also checks the file every 100 ms, for systems that report no file events. On a save it renders the file again, compares the result with the page on screen block by block and replaces only the blocks that changed. A change that cannot be applied that way, such as the first formula of a document, reloads the page.

Each top-level block carries an HTML comment with its source line. From those the preview works out the line at its top and can scroll to any line, which is what scroll sync uses.

Code blocks that name a language are colored by [gpu-lexer](https://github.com/vercel-labs/gpu-lexer), one small model for every language, which runs on WebGPU in a hidden page. The page is shown first and the colors are added when the model answers. Without WebGPU the native renderer runs the model on the CPU, and Chromium shows the code uncolored. [Mermaid](https://mermaid.js.org) draws diagrams in a second hidden page, and the preview embeds each one as an image. [KaTeX](https://katex.org) typesets math while the page is rendered.

`--split` asks the terminal for a new pane through that terminal's own scripting, for Rex, tmux, kitty, Ghostty, WezTerm, iTerm2 and others.

[Performance](docs/performance.md) explains what made scrolling hitch, how the preview avoids it, and what the numbers are.

## Credits

The alert icons in `src/alerts.ts` are [Octicons](https://github.com/primer/octicons) by GitHub (MIT).

The Chromium renderer is [pixel](https://www.npmjs.com/package/@zenbu-labs/pixel), the library behind [terminal-browser](https://github.com/zenbu-labs/terminal-browser). The native renderer uses [WebKit](https://webkit.org) and [WPE WebKit](https://wpewebkit.org).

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
