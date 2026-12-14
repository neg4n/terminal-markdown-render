---
'terminal-markdown-render': patch
---

Headings get the same ids as on GitHub in more cases. A heading with inline HTML drops the tags: `## <a name="install"></a>Install` links as `#install`, and `## <code>foo()</code> API` as `#foo-api`. A heading made only of punctuation or emoji, such as `# !!!`, has no permalink, and the headings after it keep GitHub's anchors.
