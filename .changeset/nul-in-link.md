---
'terminal-markdown-render': patch
---

A link with `%00` in its path, such as `[x](a%00.md)`, no longer closes the preview. It behaves like a link to a missing file.
