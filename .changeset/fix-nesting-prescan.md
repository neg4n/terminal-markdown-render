---
'terminal-markdown-render': patch
---

A large document nested more than 100 levels deep now gets its "nested too deeply" notice at once. Before, a 4 MB list of nested items kept the preview busy for about 8 seconds and 640 MB of memory before the notice, and a 9 MB pyramid of quotes could run out of memory. Documents that render today render as before.
