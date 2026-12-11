---
'terminal-markdown-render': patch
---

A file that starts with a byte-order mark renders like any other, so a heading on its first line stays a heading. UTF-16 files with a byte-order mark show their text instead of garbage.
