---
'terminal-markdown-render': patch
---

Raw HTML can no longer take the id of a footnote, a footnote reference or a heading. A footnote number and its back arrow always go to the footnote and the reference, even when the document has an element with `id="fn-1"`. A heading that comes after an element with its id gets the next free id, as a second heading with the same text does, so its permalink and the outline still reach it. Links to an id that only raw HTML uses work as before.
