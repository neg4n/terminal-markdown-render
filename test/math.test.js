const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter, renderBody, withoutButtons } = require("./renderer");

const inlineFormulas = (body) => (body.match(/<span class="katex">/g) || []).length;
const displayFormulas = (body) => (body.match(/<span class="katex-display">/g) || []).length;

test("inline formulas in dollars and in dollar-backtick pairs render with KaTeX", async () => {
  const body = await renderBody("Inline $E = mc^2$ math and $`a < b`$ backtick form.\n");
  assert.equal(inlineFormulas(body), 2);
  assert.doesNotMatch(body, /\$/);
  assert.match(body, /<span class="mrel">&lt;<\/span>/);
  assert.doesNotMatch(body, /<code>/);
});

test("dollar amounts and dollars next to whitespace stay text, as on GitHub", async () => {
  for (const text of ["Not math: $5 and $10.", "Nor $ x$ here", "Nor $x $ here", "Nor $x$5 here"]) {
    assert.equal(await renderBody(`${text}\n`), `<!--line:1--><p>${text}</p>\n<!--line:2-->`);
  }
});

test("an escaped dollar is a dollar and opens nothing", async () => {
  const body = await renderBody("\\$5 and \\$x$\n");
  assert.equal(inlineFormulas(body), 0);
  assert.match(body, /<p>\$5 and \$x\$<\/p>/);
});

test("dollars in code spans and code blocks stay as written", async () => {
  const { highlight } = fakeHighlighter();
  const body = await renderBody("`$x$` text\n\n```\n$y$\n```\n\n    $z$\n", highlight);
  assert.equal(inlineFormulas(body), 0);
  assert.match(body, /<code>\$x\$<\/code>/);
  assert.match(body, /<pre><code>\$y\$\n<\/code><\/pre>/);
  assert.match(body, /<pre><code>\$z\$\n<\/code><\/pre>/);
});

test("$$ on lines of its own is a display formula block that keeps the line markers right", async () => {
  const body = await renderBody("$$\n\\sum_{i=1}^n i = \\frac{n(n+1)}{2}\n$$\n\nafter\n");
  assert.match(body, /^<!--line:1--><div class="math-block"><span class="katex-display">/);
  assert.equal(displayFormulas(body), 1);
  assert.match(body, /<\/div>\n<!--line:5--><p>after<\/p>/);
});

test("$$ inside a paragraph is a display formula", async () => {
  const body = await renderBody("$$a$$ inline dollars\n");
  assert.match(body, /^<!--line:1--><p><span class="katex-display">/);
  assert.match(body, / inline dollars<\/p>/);
});

test("a math code block is a display formula without a copy button and is not highlighted", async () => {
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody("```math\n\\sqrt{2}\n```\n\n```js\nx\n```\n", highlight);
  assert.deepEqual(calls, ["x"]);
  assert.match(body, /^<!--line:1--><div class="math-block"><span class="katex-display">/);
  assert.deepEqual([...body.matchAll(/href="(md:\/\/copy\/\d+)"/g)].map((match) => match[1]), ["md://copy/1"]);
});

function tex(length) {
  const start = "a<b";
  return start + "+x".repeat((length - start.length) >> 1) + ((length - start.length) % 2 === 1 ? "y" : "");
}

test("a formula of up to 10,000 characters renders with KaTeX", async () => {
  const formula = tex(10_000);
  assert.equal(formula.length, 10_000);
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody(
    `In $${formula}$ and $$${formula}$$ text.\n\n$$\n${formula}\n$$\n\n\`\`\`math\n${formula}\n\`\`\`\n`,
    highlight,
  );
  assert.equal(inlineFormulas(body), 4);
  assert.equal(displayFormulas(body), 3);
  assert.deepEqual(calls, []);
});

test("a formula over 10,000 characters shows its source, and a math block shows as code", async () => {
  const formula = tex(10_001);
  const shown = formula.replace(/</g, "&#60;");
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody(
    `In $${formula}$ and $$${formula}$$ text.\n\n$$\n${formula}\n$$\n\n\`\`\`math\n${formula}\n\`\`\`\n`,
    highlight,
  );
  assert.equal(inlineFormulas(body), 0);
  assert.ok(body.includes(`<p>In $${shown}$ and $$${shown}$$ text.</p>`));
  assert.ok(body.includes(`<p>$$\n${shown}\n$$</p>`));
  const code = /<pre><code class="language-math">([\s\S]*?)<\/code><\/pre>/.exec(body)?.[1];
  assert.equal(code?.replace(/<\/?span[^>]*>/g, ""), `${shown}\n`);
  assert.match(body, /href="md:\/\/copy\/1"/);
  assert.deepEqual(calls, [formula]);
});

test("once a page's typeset math passes 8 MB, the formulas after it show their source", async () => {
  const formulas = Array.from({ length: 20 }, (_, i) => `${tex(9_990)}+y_{${i}}`);
  const source = `${formulas.map((formula) => `$${formula}$`).join("\n\n")}\n\n$$\nz^2\n$$\n\n\`\`\`math\nw^2\n\`\`\`\n`;
  const body = await renderBody(source);
  const paragraphs = body.split("<!--line:").slice(1, 21);
  const typeset = paragraphs.map((paragraph) => paragraph.includes('<span class="katex">'));
  const kept = typeset.indexOf(false);
  assert.ok(kept !== -1, "the last formulas show their source");
  assert.ok(typeset[0], "the first formula is typeset");
  assert.deepEqual(typeset, paragraphs.map((_, i) => i < kept), "every formula after the first one shown as source is source");
  assert.ok(paragraphs.at(-1).includes(`<p>$${formulas.at(-1).replace(/</g, "&#60;")}$</p>`));
  assert.ok(body.includes("<p>$$\nz^2\n$$</p>"), "display block");
  assert.match(body, /<pre><code class="language-math">w\^2\n<\/code><\/pre>/);
  assert.ok(body.length < 8_000_000 + 2_000_000, `${body.length} bytes`);
});

test("a formula KaTeX cannot parse shows its source and the page still renders", async () => {
  const body = await renderBody("Broken $\\frac{$ formula\n");
  assert.match(body, /<span class="katex-error" [^>]*>\\frac\{<\/span>/);
  assert.match(body, / formula<\/p>/);
});

test("a formula that overflows KaTeX's stack shows its source and the rest of the page renders", async () => {
  const formula = `${"\\sqrt{".repeat(1400)}x${"}".repeat(1400)}`;
  const source = `# Title\n\nIn $${formula}$ and $$${formula}$$ and $y$.\n\n$$\n${formula}\n$$\n\n\`\`\`math\n${formula}\n\`\`\`\n\nEnd\n`;
  const body = await renderBody(source);
  assert.ok(body.includes(`<p>In $${formula}$ and $$${formula}$$ and <span class="katex">`), "inline");
  assert.ok(body.includes(`<p>$$\n${formula}\n$$</p>`), "display");
  assert.ok(body.includes(`<pre><code class="language-math">${formula}\n</code></pre>`), "fence");
  assert.match(body, /<p>End<\/p>/);
});

test("a heading's id is made from the formula as written", async () => {
  const body = withoutButtons(await renderBody("## Area $r^2$\n"));
  assert.match(body, /<h2 id="area-r2">Area <span class="katex">/);
});

test("an image's alt text has the formula as written", async () => {
  const body = await renderBody("![The $x^2$ formula :tada:](a.png) and $y$\n");
  assert.ok(body.includes('<img src="a.png" alt="The $x^2$ formula 🎉"> and <span class="katex">'), body);
});

async function style(source) {
  const html = await createRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);
  return /<style>([\s\S]*)<\/style>/.exec(html)[1];
}

test("a page with math gets KaTeX's stylesheet with its woff2 fonts embedded", async () => {
  const css = await style("$x$\n");
  const faces = [...css.matchAll(/@font-face\{[^}]*\}/g)].map((match) => match[0]);
  assert.ok(faces.length >= 20, `${faces.length} fonts`);
  for (const face of faces) assert.match(face, /src:url\(data:font\/woff2;base64,[A-Za-z0-9+/]+=*\) format\("woff2"\)\}$/);
  for (const family of ["KaTeX_Main", "KaTeX_Math"]) {
    assert.ok(faces.some((face) => face.includes(`font-family:${family};`) && face.includes("data:font/woff2;base64,")), family);
  }
  assert.doesNotMatch(css, /md:|fonts\/|\.woff\)|\.ttf\)/);
});

test("a page without math does not get KaTeX's stylesheet", async () => {
  assert.doesNotMatch(await style("$5 and $10\n"), /@font-face|KaTeX_|data:font/);
});

test("long paragraphs of words or of formulas render in linear time", async () => {
  const words = Array.from({ length: 20000 }, (_, i) => `word${i}`).join(" ");
  let start = Date.now();
  await renderBody(`${words}\n`);
  assert.ok(Date.now() - start < 2000, `words took ${Date.now() - start} ms`);

  const formulas = Array.from({ length: 5000 }, () => "$x$").join(" ");
  start = Date.now();
  assert.equal(inlineFormulas(await renderBody(`${formulas}\n`)), 5000);
  assert.ok(Date.now() - start < 2000, `formulas took ${Date.now() - start} ms`);

  const amounts = Array.from({ length: 20000 }, (_, i) => `$${i}`).join(" ");
  start = Date.now();
  assert.equal(inlineFormulas(await renderBody(`${amounts}\n`)), 0);
  assert.ok(Date.now() - start < 2000, `dollar amounts took ${Date.now() - start} ms`);
});
