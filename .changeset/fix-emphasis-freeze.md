---
'terminal-markdown-render': patch
---

A paragraph full of `*` and `_` no longer freezes the preview or replaces the page with "The file could not be rendered". Before, a 24 KB paragraph of `*a_` repeated took about 9 seconds to show, a 128 KB paragraph of words joined by underscores took about 10, and a 7 KB run of asterisks failed with "Maximum call stack size exceeded". Each now renders in about a tenth of a second or less. A paragraph with more than 500 `*` and `_` shows them as written, without bold or italics, and its code spans stay as they are. The busiest paragraph in 69,000 real documents has 49.
