---
'terminal-markdown-render': patch
---

A link with a malformed percent escape, such as `[x](100%.md)`, no longer crashes the preview. It behaves like a link to a missing file.
