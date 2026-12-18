---
'terminal-markdown-render': patch
---

Code in a list or a quote gets its colours, and a Mermaid diagram in a list gets drawn, as soon as the first page shows. Before, the preview started its highlighter and diagram helpers early only for code blocks at the start of a line, so in these documents the colours and diagrams arrived later.
