---
'terminal-markdown-render': patch
---

Markdown links and images with `javascript:`, `vbscript:` or `data:` URLs show their text without a link or image source, and a bare `ftp://` URL shows as plain text, as on GitHub. Links to `#user-content-<heading>` jump to that heading.
