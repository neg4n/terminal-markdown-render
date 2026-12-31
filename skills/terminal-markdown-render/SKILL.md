---
name: terminal-markdown-render
description: Show a Markdown file to the user as rendered HTML in a terminal pane next to the conversation, with live reload. Use it when the user asks to preview, render, open or show a Markdown file, and when you have written a document the user will read in the terminal, such as a plan, a report, a README or notes. Covers how to open the preview from an agent, what updates without you, and which Markdown renders.
---

# terminal-markdown-render

Renders a Markdown file with a real browser engine and draws the page in a terminal pane. The user reads the rendered page while you keep working in your own pane.

## Open a preview

```sh
terminal-markdown-render path/to/file.md
```

When an agent runs the command, the preview opens in a new pane to the right of the agent's pane and the command returns at once with exit code 0. The preview keeps running in that pane until the user quits it with `q` or `ctrl+c`.

- The file must exist, so write it first. It renders as Markdown whatever its extension.
- `--split right|left|down|up` picks the side. `--size 0.4` sets the new pane's share of the split, from 0.2 to 0.95.
- If the command is not installed, run `npx --yes terminal-markdown-render path/to/file.md`. Where the system has no WebKit that it can use, the first run downloads Chromium, about 125 MB, so tell the user before you start it. Macs with Apple silicon and macOS 15 or later download nothing.

## Edit the file, do not reopen it

The preview updates when the file changes on disk and keeps its scroll position. After an edit, do nothing. A second run opens a second preview of the same file.

A link to another Markdown file (`.md`, `.markdown`, `.mdown`, `.mkdn`, `.mkd` or `.mdx`) opens that file in the same preview, and the preview then updates when that file changes. Web links open in the user's browser.

The user presses `ctrl+o`, `alt+left` or `ctrl+[` to go back to the document or heading a link came from, and `ctrl+i`, `alt+right` or `ctrl+]` to go forward again. `ctrl+i` and `ctrl+[` need a terminal with the Kitty keyboard protocol. The tabs at the top of the preview name the documents the user came through, and a click on one goes back to it.

## What renders

- GitHub Flavored Markdown: tables, task lists, strikethrough, autolinks.
- Fenced code blocks, highlighted when the fence names a language. A block over 100,000 characters shows uncolored. A `diff` or `patch` block shows added lines green, removed lines red and hunk headers cyan.
- YAML front matter between `---` lines at the very top shows as a table. If it is not a YAML mapping it shows as a code block.
- Footnotes: `[^1]` in the text and `[^1]: note` anywhere in the file. Indent a note's further paragraphs by four spaces. The notes show at the end of the page.
- Emoji shortcodes such as `:tada:`, with GitHub's names. GitHub's image-only ones such as `:octocat:` stay text.
- GitHub alerts: `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`.
- Images from a relative path or from the web. A root-relative path such as `/docs/logo.png` points at the repository root, as on GitHub. Links work the same way.
- Raw HTML that GitHub keeps, such as `<details>`, `<summary>`, `<kbd>`, `<sub>`, `<sup>`, `<picture>`, `<img>` and `<div align="center">`. Other tags are dropped and their text kept. The `style`, `class`, `data-*` and event attributes are dropped. Scripts do not run.
- Math, as on GitHub: `$…$` or `` $`…`$ `` inline, `$$` on the lines before and after a display formula, or a ```` ```math ```` block. A `$` followed by a space or a closing `$` followed by a digit stays a dollar sign, so `$5 and $10` is text.
- Mermaid diagrams in a ```` ```mermaid ```` block, in the terminal's light or dark theme. A diagram with a syntax error, or over 50,000 characters, shows as plain code. Font Awesome icons (`fa:`) in labels do not show.

## When it fails

- `unrecognized terminal` or `could not open pane`: the command cannot open a pane in this terminal. Give the user the command to run in a pane of their own.
- `no such file`: the path is wrong, or the file is not written yet.
- `Downloading it once`: not a failure. The preview needs Chromium on this system. Let the command finish.
- `unzip is not installed`: ask the user to install `unzip`, then run the command again.
- `cannot draw on this system yet`: nothing can show the preview here. On Windows, it works inside WSL2.
- `not a file`: the path is a directory, or a symlink to a file that does not exist.

The preview needs a terminal with the Kitty graphics protocol, such as Rex, kitty, Ghostty or WezTerm.
