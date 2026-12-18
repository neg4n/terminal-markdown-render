---
'terminal-markdown-render': patch
---

A raw `<pre>` that starts with a blank line keeps it. In a document whose raw HTML leaves a tag open, the preview dropped one of the blank lines at the top of such a block.
