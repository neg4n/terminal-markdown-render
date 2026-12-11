---
'terminal-markdown-render': patch
---

`--size` without `--split` in a terminal now fails with a message instead of being ignored. A directory or a broken symlink is reported as "not a file" instead of "no such file".
