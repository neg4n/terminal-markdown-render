---
'terminal-markdown-render': patch
---

A file that cannot be shown gets a page that names it and says why: it does not exist, permission is denied, it is a directory, or it could not be rendered. The preview used to stay blank. A directory or a broken symlink on the command line is reported as "not a file" instead of "no such file", and `--size` without `--split` in a terminal fails with a message instead of being ignored.
