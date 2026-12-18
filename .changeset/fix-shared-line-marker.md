---
'terminal-markdown-render': patch
---

A list item that holds only a no-break space no longer gives the page two blocks that start on the same line. The empty list and the text after it now share one line marker, so every line of the file has at most one place in the preview to scroll to.
