---
'terminal-markdown-render': patch
---

On systems that report file changes, a save shows as soon as the file stops changing, instead of at the next check of the file. Any change to the file counts, not only a new modification time, so a file moved away and back, or made readable again, shows at once. A save made while a document is opening is shown once it has opened, and so is a file created just after the preview said it does not exist.
