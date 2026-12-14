---
'terminal-markdown-render': patch
---

Documents that used to hang, crash or use gigabytes of memory now render or get a notice. A 2.5 MB file packed with links and a file with tens of thousands of blocks render. A document nested too deeply shows a notice instead of freezing the preview. A code block over 100,000 characters, or one that takes more than 10 seconds to color, shows uncolored. A link to `/dev/zero` or another path that is not a regular file shows a notice, and so does a Markdown file over 32 MiB. A link with a malformed percent escape or `%00`, such as `[x](100%.md)`, behaves like a link to a missing file instead of closing the preview. A program that sends an endless line to the scroll sync socket is disconnected, and at most 64 editors connect at once.
