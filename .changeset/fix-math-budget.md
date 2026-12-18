---
'terminal-markdown-render': patch
---

A document with many long formulas no longer turns into a page of tens of megabytes. Twenty formulas of 10,000 characters made a 30 MB page that took over a second to render. Now, once a document's typeset math passes 8 MB, the formulas after that show as their source, and the same document makes a 9.5 MB page in about half a second. Documents with less math render as before.
