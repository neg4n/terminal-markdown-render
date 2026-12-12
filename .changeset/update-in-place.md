---
'terminal-markdown-render': minor
---

A save updates only the blocks of the page that changed, so the preview keeps its scroll position and unchanged blocks keep their state, such as an open section or a loaded image. Only a document whose raw HTML is not balanced, such as a `<div>` that is never closed, reloads instead. An image file that changes on disk shows again only when its block changes or the page reloads.
