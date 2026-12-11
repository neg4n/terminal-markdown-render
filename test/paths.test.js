const test = require("node:test");
const assert = require("node:assert/strict");

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { decodePath, hasMarkdownExtension, resolveLocal } = require("../dist/paths.js");

// <tmp>/outside/notes.md, <tmp>/repo/{.git/, LICENSE, docs/README.md, docs/logo.png}, and a worktree
// <tmp>/worktree/{.git file, LICENSE, docs/README.md}.
function tree(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmr-paths-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const write = (relative, text = "x") => {
    const file = path.join(base, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  fs.mkdirSync(path.join(base, "repo", ".git"), { recursive: true });
  write("repo/LICENSE");
  write("repo/docs/logo.png");
  write("worktree/.git", "gitdir: /elsewhere");
  write("worktree/LICENSE");
  return {
    base,
    repoDoc: write("repo/docs/README.md"),
    worktreeDoc: write("worktree/docs/README.md"),
    outsideDoc: write("outside/notes.md"),
  };
}

test("a root-relative path that does not exist resolves against the repository root", (t) => {
  const { base, repoDoc } = tree(t);
  assert.equal(resolveLocal("/LICENSE", repoDoc), path.join(base, "repo", "LICENSE"));
  assert.equal(resolveLocal("/docs/logo.png", repoDoc), path.join(base, "repo", "docs", "logo.png"));
});

test("a .git file marks a repository root too", (t) => {
  const { base, worktreeDoc } = tree(t);
  assert.equal(resolveLocal("/LICENSE", worktreeDoc), path.join(base, "worktree", "LICENSE"));
});

test("a path that exists as given wins over the repository", (t) => {
  const { repoDoc, outsideDoc } = tree(t);
  assert.equal(resolveLocal(outsideDoc, repoDoc), outsideDoc);
});

test("a path found nowhere, or a document outside any repository, keeps the path as given", (t) => {
  const { repoDoc, outsideDoc } = tree(t);
  assert.equal(resolveLocal("/missing.md", repoDoc), "/missing.md");
  assert.equal(resolveLocal("/LICENSE", outsideDoc), "/LICENSE");
});

test("a root-relative link cannot leave the repository", (t) => {
  const { repoDoc, outsideDoc } = tree(t);
  const target = `/../${path.basename(path.dirname(outsideDoc))}/${path.basename(outsideDoc)}`;
  assert.equal(resolveLocal(target, repoDoc), target);
  assert.equal(resolveLocal("/docs/../../outside/notes.md", repoDoc), "/docs/../../outside/notes.md");
});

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

test("decodePath gives null for an escaped NUL", () => {
  assert.equal(decodePath("/tmp/a%00.md"), null);
  assert.equal(decodePath("/tmp/%00/a.md"), null);
});
