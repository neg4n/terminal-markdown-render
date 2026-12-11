const test = require("node:test");
const assert = require("node:assert/strict");

const { decodePath, hasMarkdownExtension } = require("../dist/paths.js");

test("hasMarkdownExtension accepts the Markdown extensions in any case", () => {
  for (const name of ["a.md", "a.markdown", "a.mdown", "a.mkdn", "a.mkd", "a.mdx", "/x/README.MD", "b.MdX"]) {
    assert.equal(hasMarkdownExtension(name), true, name);
  }
});

test("hasMarkdownExtension rejects other files", () => {
  for (const name of ["notes.txt", "README", "image.png", "a.md.bak", "/x/md", "a.mdxx"]) {
    assert.equal(hasMarkdownExtension(name), false, name);
  }
});

test("decodePath decodes percent escapes", () => {
  assert.equal(decodePath("/notes/my%20file.md"), "/notes/my file.md");
  assert.equal(decodePath("/caf%C3%A9.md"), "/café.md");
});

test("decodePath gives null for a malformed escape instead of throwing", () => {
  assert.equal(decodePath("/notes/100%.md"), null);
  assert.equal(decodePath("/notes/bad%zz.md"), null);
  assert.equal(decodePath("/notes/%C3.md"), null);
});
