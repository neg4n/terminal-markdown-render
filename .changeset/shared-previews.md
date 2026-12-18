---
'terminal-markdown-render': minor
---

Previews started with `TERMINAL_MARKDOWN_RENDER_SHARE=1` share one background process, so a further preview appears sooner and uses less memory. On one Linux machine, a second preview of the same document appeared in 0.43 to 0.52 s instead of 0.92 to 0.94 s, and the two previews together used about 840 MB instead of about 1010 MB. Sharing is opt-in for now. The background process exits 30 seconds after its last preview closes. If anything goes wrong, the preview runs in its own process, as it does without the variable.
