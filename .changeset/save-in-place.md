---
'terminal-markdown-render': minor
---

A save updates only the blocks of the page that changed, so the preview keeps its scroll position and unchanged blocks keep their state, such as an open section or a loaded image. A save of a 42 KB README shows in about 20 ms, on an Apple M5 MacBook and on a ThinkPad from 2017 alike. A document whose raw HTML is not balanced, such as a `<div>` that is never closed, still reloads on each save. An image file that changes on disk shows again only when its block changes or the page reloads.
