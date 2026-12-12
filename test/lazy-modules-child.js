const DOCUMENTS = {
  plain: "# Plain\n\nA README with a [link](other.md), `code`, a time of 10:30 and 5 > 3.\n\n```js\nconst a = 1;\n```\n",
  angles: "# Angles\n\n`a < b`, <https://example.com>, 3 < 5 and a <-- arrow.\n\n```js\nif (a < b) f(<div />);\n```\n",
  math: "# Math\n\nEuler: $e^{i\\pi} = -1$\n",
  emoji: "# Emoji\n\nParty :tada:\n",
  html: "# HTML\n\n<kbd>Ctrl</kbd> and <b>bold</b>\n",
  frontmatter: "---\ntitle: Front\n---\n\n# Body\n",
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
