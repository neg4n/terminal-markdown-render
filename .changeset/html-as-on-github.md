---
'terminal-markdown-render': minor
---

Raw HTML and URLs are handled as on GitHub, which can change how a document from 0.2.0 looks. Raw HTML keeps only the tags and attributes GitHub keeps. Other tags, such as `<button>`, `<form>`, `<svg>` or `<font>`, are removed and their text stays, and the `style`, `class`, `data-*` and event attributes are removed. `<title>`, `<textarea>`, `<style>`, `<xmp>`, `<iframe>`, `<noembed>`, `<noframes>`, `<script>` and `<plaintext>` show as text. Comments are hidden. A link with a `javascript:`, `vbscript:` or `data:` URL shows only its text, an image with one shows without a source, and a bare `ftp://` URL is plain text. A link to `#user-content-<heading>` jumps to that heading.
