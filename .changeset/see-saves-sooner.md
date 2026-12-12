---
'terminal-markdown-render': patch
---

On systems that report file changes, the preview shows a save as soon as the file has stopped changing for a few milliseconds, instead of at its next check of the file. Elsewhere it still checks the file several times a second.
