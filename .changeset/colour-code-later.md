---
'terminal-markdown-render': patch
---

The preview opens without waiting for syntax highlighting and colours the code when it is ready. A save is shown the same way. A document whose raw HTML is not balanced still waits for its colours, because it reloads to show each save.
