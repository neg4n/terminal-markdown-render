import path from "node:path";

// Without pixel, so that bin.ts can print them where neither renderer runs.

export const USAGE = `usage: terminal-markdown-render <file.md> [--split right|left|down|up] [--size <0.2-0.95>]
       terminal-markdown-render --skill

Previews a Markdown file in this terminal pane. With --split, or when stdout is
not a terminal, the preview opens in a new pane next to this one.

tmdr is a shorter name for the same command.

AI agents: run terminal-markdown-render --skill to print the usage guidelines.

Keys: q or ctrl+c quits. ctrl+o, alt+left or ctrl+[ goes back to the document or
heading a link came from, and ctrl+i, alt+right or ctrl+] goes forward again. In
the outline's filter field, q types.

The system's WebKit draws the page on Apple silicon Macs with macOS 15 or later
and on x64 Linux with WPE WebKit 2.54 or later. Chromium does everywhere else.
--renderer native or --renderer pixel (Chromium), or TMDR_RENDERER with the same
word, overrides that.
`;

export const SKILL = path.join(__dirname, "..", "skills", "terminal-markdown-render", "SKILL.md");
