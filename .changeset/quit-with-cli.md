---
'terminal-markdown-render': patch
---

The preview quits when the `terminal-markdown-render` process is killed, even with `kill -9`, instead of leaving browser processes running in the background.
