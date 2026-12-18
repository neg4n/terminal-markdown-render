---
'terminal-markdown-render': patch
---

Scroll sync stays in step around raw HTML that leaves a `<table>` open. The browser shows the blocks after such a table above it, and the lines around the table scrolled the preview to the wrong place. The preview now skips the lines it cannot place.
