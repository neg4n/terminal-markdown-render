const test = require("node:test");
const assert = require("node:assert/strict");

const { decodePath } = require("../dist/paths.js");

test("decodePath decodes percent escapes", () => {
  assert.equal(decodePath("/notes/my%20file.md"), "/notes/my file.md");
  assert.equal(decodePath("/caf%C3%A9.md"), "/café.md");
});

test("decodePath gives null for a malformed escape instead of throwing", () => {
  assert.equal(decodePath("/notes/100%.md"), null);
  assert.equal(decodePath("/notes/bad%zz.md"), null);
  assert.equal(decodePath("/notes/%C3.md"), null);
});
