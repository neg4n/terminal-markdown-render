const fs = require("node:fs");
const path = require("node:path");

const { lazyList, NESTED_TO_DEPTH } = require("../../test/nesting-documents");
const { tagSoupDocument } = require("../../test/tag-soup");

function smallCorpus(base) {
  return [
    { group: "repository files", chains: () => files(base, repositoryFiles(base)) },
    { group: "lazy-modules documents", chains: () => lazyModules(base) },
    { group: "spanning documents", chains: (limit) => spanning(base, Math.min(25, limit), 5) },
  ];
}

function largeCorpus(base) {
  return [
    { group: "repository files", chains: () => files(base, repositoryFiles(base)) },
    { group: "node_modules files", chains: () => files(base, walk(base, "node_modules")) },
    { group: "lazy-modules documents", chains: () => lazyModules(base) },
    { group: "spanning documents", chains: (limit) => spanning(base, Math.min(500, limit), 20) },
    { group: "nesting", chains: () => nesting(base) },
    { group: "tag soups", chains: (limit) => tagSoups(base, Math.min(400, limit)) },
  ];
}

function repositoryFiles(base) {
  return [
    ...listed(base, "test/fixtures"),
    "README.md",
    "CHANGELOG.md",
    ...listed(base, "docs"),
    ...listed(base, ".changeset"),
    ...walk(base, "skills"),
  ];
}

function lazyModules(base) {
  const { DOCUMENTS } = require(path.join(base, "test", "lazy-modules-child.js"));
  return Object.entries(DOCUMENTS).map(([name, source]) => ({ name: `lazy-modules ${name}`, docs: [source] }));
}

function files(base, names) {
  return names.map((name) => ({ name, docs: [fs.readFileSync(path.join(base, name), "utf8")] }));
}

function listed(base, directory) {
  return fs
    .readdirSync(path.join(base, directory))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => path.join(directory, name));
}

function walk(base, relative) {
  const found = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(path.join(base, directory), { withFileTypes: true }).sort(byName)) {
      const inside = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(inside);
      else if (entry.isFile() && entry.name.endsWith(".md")) found.push(inside);
    }
  };
  visit(relative);
  return found;
}

function byName(a, b) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function spanning(base, seeds, edits) {
  const { edit, random, spanningDocument } = require(path.join(base, "test", "page-edits.js"));
  return Array.from({ length: seeds }, (_, index) => {
    const seed = index + 1;
    const next = random(seed);
    const docs = [spanningDocument(next)];
    for (let step = 0; step < edits; step++) docs.push(edit(docs[step], next).source);
    return { name: `spanning seed ${seed}`, docs };
  });
}

function nesting(base) {
  const { MAX_NESTING } = require(path.join(base, "dist", "nesting.js"));
  const chains = [];
  for (const [name, generate] of Object.entries(NESTED_TO_DEPTH)) {
    for (const depth of [MAX_NESTING + 1, MAX_NESTING, 50, 10, 1]) {
      chains.push({ name: `nesting ${name} ${depth}`, docs: [generate(depth)] });
    }
  }
  for (const lines of [10, 200]) chains.push({ name: `nesting lazyList ${lines}`, docs: [lazyList(lines)] });
  return chains;
}

function tagSoups(base, seeds) {
  const { random } = require(path.join(base, "test", "page-edits.js"));
  const { ALLOWED_ELEMENTS } = require(path.join(base, "dist", "html-allowlist.js"));
  return Array.from({ length: seeds }, (_, index) => ({
    name: `tag soup seed ${index + 1}`,
    docs: [tagSoupDocument(random(index + 1), ALLOWED_ELEMENTS)],
  }));
}

module.exports = { largeCorpus, smallCorpus };
