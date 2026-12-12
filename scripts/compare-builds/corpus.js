// The documents both builds render. Everything comes from the baseline checkout, so the corpus is the same for every
// commit compared against it. A chain is a document followed by edits of it; a single document is a chain of one.
// A corpus is a list of groups of chains, so that --limit can take the first chains of every group.
const fs = require("node:fs");
const path = require("node:path");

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
    { group: "nesting", chains: () => nesting() },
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

// The generators of test/nesting.test.js, at depths the renderer accepts and at the first it refuses.
function nesting() {
  const growingQuote = (depth) => Array.from({ length: depth }, (_, i) => `${">".repeat(i + 1)} a`).join("\n") + "\n";
  const listChain = (depth) => Array.from({ length: depth }, (_, i) => `${" ".repeat(2 * i)}- a`).join("\n") + "\n";
  const fenceInListChain = (depth) => {
    const indent = " ".repeat(2 * depth);
    return `${listChain(depth)}${indent}\`\`\`\n${indent}code\n${indent}\`\`\`\n`;
  };
  const mixed = (depth) => `${Array.from({ length: depth }, (_, i) => (i % 2 === 0 ? "> " : "- ")).join("")}a\n`;
  const nestedNotes = (depth) => `${"[^a]: ".repeat(depth)}x\n\ny[^a]\n`;
  const lazyList = (lines) => Array.from({ length: lines }, (_, i) => `> - a${i}\nb${i}`).join("\n") + "\n";
  const generators = { growingQuote, listChain, fenceInListChain, mixed, nestedNotes };
  const chains = [];
  for (const [name, generate] of Object.entries(generators)) {
    for (const depth of [101, 100, 50, 10, 1]) {
      chains.push({ name: `nesting ${name} ${depth}`, docs: [generate(depth)] });
    }
  }
  for (const lines of [10, 200]) chains.push({ name: `nesting lazyList ${lines}`, docs: [lazyList(lines)] });
  return chains;
}

// The tag-soup documents of test/raw-html-scopes.test.js.
function tagSoups(base, seeds) {
  const { random } = require(path.join(base, "test", "page-edits.js"));
  const { ALLOWED_ELEMENTS } = require(path.join(base, "dist", "html-allowlist.js"));
  const NAMES = [...ALLOWED_ELEMENTS, "main", "nav", "template", "select", "button", "form", "table", "x-y"];
  const VOID = new Set(["br", "hr", "img", "source", "wbr", "input"]);
  const soup = (next, length, nested) => {
    const pick = (list) => list[Math.floor(next() * list.length)];
    const open = [];
    let html = "";
    for (let index = 0; index < length; index++) {
      const roll = next();
      if (roll < 0.35) {
        const name = pick(NAMES);
        html += `<${name}>`;
        if (!VOID.has(name)) open.push(name);
      } else if (roll < 0.6 && !nested) html += `</${pick(NAMES)}>`;
      else if (roll < 0.6) html += open.length > 0 ? `</${open.pop()}>` : "x";
      else if (roll < 0.75 && !nested) html += pick(["~~", "*", "**", "_", "`"]);
      else html += pick(["x", " y ", "it's", "[z](u)"]);
    }
    if (nested) html += open.reverse().map((name) => `</${name}>`).join("");
    return html;
  };
  const document = (next) => {
    const blocks = ["# Start", "## Next"];
    const count = 2 + Math.floor(next() * 6);
    const nested = next() < 0.4;
    const inline = () => soup(next, 1 + Math.floor(next() * 8), nested);
    for (let index = 0; index < count; index++) {
      const kind = Math.floor(next() * 12);
      if (kind === 0) blocks.push(`## Heading ${inline()}`);
      else if (kind === 1) blocks.push(`Some ${inline()} text[^n${index}]`);
      else if (kind === 2) blocks.push(`- item ${inline()}\n  - nested ${inline()}\n- next`);
      else if (kind === 3) blocks.push(`> quoted ${inline()}`);
      else if (kind === 4) blocks.push(`> [!NOTE]\n> alert ${inline()}`);
      else if (kind === 5) blocks.push(`| a | b |\n|---|---|\n| ${inline()} | ${inline()} |`);
      else if (kind === 6) {
        blocks.push(`See [the ${inline()} link](x.md) and ~~struck ${inline()}~~ and *em ${inline()}*`);
      }
      else if (kind === 7) blocks.push(`- item\n\n  <div>${inline()}`);
      else if (kind === 8) blocks.push(`[^n${index}]: note ${inline()}`);
      else blocks.push(`<div>${soup(next, 1 + Math.floor(next() * 10), nested)}${nested ? "</div>" : ""}`);
    }
    return `${blocks.join("\n\n")}\n\nlast[^n1]\n`;
  };
  return Array.from({ length: seeds }, (_, index) => ({
    name: `tag soup seed ${index + 1}`,
    docs: [document(random(index + 1))],
  }));
}

module.exports = { largeCorpus, smallCorpus };
