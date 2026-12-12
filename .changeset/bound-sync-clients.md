---
'terminal-markdown-render': patch
---

A program that connects to the preview's scroll sync socket and sends an endless line no longer drives the preview to full CPU and gigabytes of memory. The preview drops such a connection and accepts at most 64 editors at once.
