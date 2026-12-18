---
'terminal-markdown-render': patch
---

A file that a program rewrites in two parts, with a short pause between them, no longer shows its first half for a moment. When a save leaves the file shorter than the page on screen, the preview now waits 40 ms for the file to stop changing instead of 5 ms. Editors that save by writing a new file and renaming it over the old one are not affected.
