---
'terminal-markdown-render': minor
---

Raw HTML keeps only the tags and attributes GitHub keeps. Other tags, such as `<button>`, `<form>`, `<svg>` or `<font>`, are removed and their text stays. The `style`, `class`, `data-*` and event attributes are removed. Comments are hidden. Links and images in raw HTML lose `javascript:`, `vbscript:` and `data:` URLs.
