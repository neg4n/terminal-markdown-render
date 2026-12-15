---
'terminal-markdown-render': patch
---

The preview starts again after `npm install` and `npx`. The package asked for any `@zenbu-labs/pixel` 0.4 release, and npm installed 0.4.26, which needs React 19 and crashed on start next to this package's React 18. pixel is now pinned to 0.4.1, the version the package was built and tested with.
