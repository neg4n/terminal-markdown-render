---
'terminal-markdown-render': minor
---

Raw HTML keeps only the tags and attributes GitHub keeps. Other tags such as `<button>`, `<form>`, `<svg>` or `<font>` disappear and leave their text, `style`, `class`, `data-*` and event attributes are dropped, comments are hidden, and `javascript:`, `vbscript:` and `data:` URLs are removed from links and images.
