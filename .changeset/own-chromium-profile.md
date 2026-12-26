---
'terminal-markdown-render': patch
---

Each preview now runs Chromium in its own temporary profile and deletes it when the preview closes. Before, every preview shared one profile in `~/Library/Application Support/terminal-markdown-render`, and two previews open at once damaged each other's disk and GPU caches: two previews started together logged 5 to 13 cache errors in 15 seconds, and now log none.
