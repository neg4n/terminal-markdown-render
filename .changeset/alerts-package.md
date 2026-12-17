---
'terminal-markdown-render': patch
---

GitHub alerts such as `> [!NOTE]` now come from the [`marked-github-markdown-alerts`](https://www.npmjs.com/package/marked-github-markdown-alerts) package on npm instead of a copy of its source inside this package. Alerts render the same as before.
