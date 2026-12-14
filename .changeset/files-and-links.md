---
'terminal-markdown-render': minor
---

The file named on the command line renders as Markdown whatever its extension, so `notes.txt` or `README` gets live reload and scroll sync too. Links to `.mdown`, `.mkdn`, `.mkd` and `.mdx` files open in the preview like `.md` and `.markdown`. Root-relative links and images such as `[licence](/LICENSE)` or `<img src="/docs/logo.png">` point at the root of the git repository that holds the document, as on GitHub. A path that exists from the filesystem root still opens as given.
