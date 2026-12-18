---
'terminal-markdown-render': patch
---

A long document with an unclosed inline tag such as `<span>` in many paragraphs renders instead of showing "The document is nested too deeply to preview." The preview now measures how deep the browser would nest the page. Raw HTML that a browser really nests more than 512 elements deep is still refused. That includes an unclosed `<b>`, `<i>` or `<em>` in each of hundreds of paragraphs, because the browser opens each of them again inside the next paragraph.
