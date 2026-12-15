---
'terminal-markdown-render': patch
---

When the Electron build that draws the preview is missing, the command says why and prints the one command that downloads it, with its full path. npm 12 and pnpm skip a dependency's install script unless it is allowed, and npx keeps reusing an install made that way. In a terminal it also offers to download it right away.
