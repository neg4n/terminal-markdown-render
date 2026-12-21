---
'terminal-markdown-render': patch
---

A line of quote markers before a tag, such as `> > > > <div>`, no longer freezes the preview. Before, each extra marker doubled the time the nesting check took, so 24 markers took half a second and 100 never finished. A numbered or bulleted list item that opens an HTML block, such as `1. <div>`, no longer gets a document refused as nested too deeply when the deep-looking lines after it are part of that block.
