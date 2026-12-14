---
'terminal-markdown-render': patch
---

Documents open and update sooner. The page shows before its code is colored, and the colors follow. All code blocks of a document are highlighted in one pass, code blocks that did not change keep their colors on a save, and highlighting for a page that a newer save replaced stops. What renders math, front matter, emoji shortcodes and raw HTML loads only when a document needs it, and the permalink and copy icons are defined once per page. A document whose raw HTML is not balanced still waits for its colors, because it reloads to show each save.
