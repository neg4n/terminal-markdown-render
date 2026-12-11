---
'terminal-markdown-render': patch
---

The preview shows a notice instead of reading a path that is not a regular file, such as a link to `/dev/zero`, which used to keep it reading without end. A Markdown file over 32 MiB shows a notice that it is too large to preview.
