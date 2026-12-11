---
'terminal-markdown-render': patch
---

Code highlighting no longer eats gigabytes of memory or hangs the preview. A code block over 100,000 characters shows uncolored, blocks are colored one at a time, and a block that takes more than 10 seconds shows uncolored while the next one is colored again.
