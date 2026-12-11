// Run as `node lazy-modules-child.js <document>...`: renders the named documents in order, each with a new renderer,
// and prints as JSON, for each, the page and which of the packages loaded on first use had been loaded by then.
// Required, it only gives the documents.

const DOCUMENTS = {
  plain: "# Plain\n\nA README with a [link](other.md), `code`, a time of 10:30 and 5 > 3.\n\n```js\nconst a = 1;\n```\n",
  // Its `<` are in a code span, a code block, an autolink and prose, none of them raw HTML.
  angles: "# Angles\n\n`a < b`, <https://example.com>, 3 < 5 and a <-- arrow.\n\n```js\nif (a < b) f(<div />);\n```\n",
  math: "# Math\n\nEuler: $e^{i\\pi} = -1$\n",
  emoji: "# Emoji\n\nParty :tada:\n",
  html: "# HTML\n\n<kbd>Ctrl</kbd> and <b>bold</b>\n",
  frontmatter: "---\ntitle: Front\n---\n\n# Body\n",
  // Its <b> is closed in a later paragraph, so the page is settled.
  settled: "# Settled\n\n<b>bold\n\nstill bold</b>\n",
};

const PACKAGE = /\/node_modules\/(katex|yaml|gemoji|htmlparser2|parse5)\//;

async function main(names) {
  const loaded = new Set();
  require("node:module").registerHooks({
    load(url, context, nextLoad) {
      const name = PACKAGE.exec(url)?.[1];
      if (name) loaded.add(name);
      return nextLoad(url, context);
    },
  });
  const { createRenderer } = require("../dist/render.js");
  const { colors, fakeHighlighter } = require("./renderer");
  const mixed = require("./mixed");
  const results = [{ page: null, loaded: [...loaded].sort() }];
  for (const name of names) {
    const page =
      name === "mixed"
        ? mixed.comparable(await createRenderer(mixed)(mixed.SOURCE, "mixed.md", colors))
        : await createRenderer({ highlight: fakeHighlighter().highlight })(DOCUMENTS[name], "test", colors);
    results.push({ page, loaded: [...loaded].sort() });
  }
  process.stdout.write(JSON.stringify(results));
}

if (require.main === module) void main(process.argv.slice(2));

module.exports = { DOCUMENTS };
