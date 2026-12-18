const assert = require("node:assert/strict");
const { test } = require("node:test");

const { fakeHighlighter, renderBody, withoutButtons } = require("./renderer");

const notes = [
  "Text with a note[^1] and another[^named] and repeat[^1].",
  "",
  "[^1]: First note.",
  "[^named]: Named note with **bold**.",
  "",
  "    indented continuation para",
  "",
  "After the notes.",
  "",
].join("\n");

test("references link to their notes, numbered by first reference", async () => {
  const body = await renderBody(notes);
  const ref = (label, id, number) =>
    `<sup><a href="#fn-${label}" id="${id}" data-footnote-ref aria-describedby="footnote-label">${number}</a></sup>`;
  assert.ok(
    body.includes(
      `<p>Text with a note${ref("1", "fnref-1", 1)} and another${ref("named", "fnref-named", 2)} ` +
        `and repeat${ref("1", "fnref-1-2", 1)}.</p>`,
    ),
  );
});

test("one section at the end lists the notes with a back link per reference", async () => {
  const body = await renderBody(notes);
  assert.equal(body.match(/<section/g).length, 1);
  const section = /<section data-footnotes class="footnotes">([\s\S]*)<\/section>\n<!--line:9-->$/.exec(body)[1];
  assert.equal(
    section,
    [
      '<h2 id="footnote-label" class="sr-only">Footnotes</h2>',
      "<ol>",
      '<li id="fn-1">',
      '<p>First note. <a href="#fnref-1" data-footnote-backref aria-label="Back to reference 1">↩</a> ' +
        '<a href="#fnref-1-2" data-footnote-backref aria-label="Back to reference 1-2">↩<sup>2</sup></a></p>',
      "</li>",
      '<li id="fn-named">',
      "<p>Named note with <strong>bold</strong>.</p>",
      '<p>indented continuation para <a href="#fnref-named" data-footnote-backref aria-label="Back to reference 2">↩</a></p>',
      "</li>",
      "</ol>",
      "",
    ].join("\n"),
  );
});

test("blocks after a definition keep their line markers", async () => {
  const body = await renderBody(notes);
  assert.match(body, /<!--line:8--><p>After the notes.<\/p>/);
  const source = "Ref[^a].\n\n[^a]: lazy\ncontinued\n\n    ```js\n    code\n    ```\n# After\n\npara\n";
  const { highlight, calls } = fakeHighlighter();
  const nested = withoutButtons(await renderBody(source, highlight));
  assert.match(nested, /<!--line:9--><h1 id="after">After<\/h1>\n<!--line:11--><p>para<\/p>/);
  assert.deepEqual(calls, ["code"]);
  assert.match(nested, /<p>lazy\ncontinued<\/p>\n<pre><code class="language-js"><span class="t-keyword">code<\/span>/);
});

test("a note ending in a list gets its back link after the list", async () => {
  const body = await renderBody("Nested[^n].\n\n[^n]: Para one.\n\n    - list in note\n");
  assert.match(body, /<ul>\n<li>list in note<\/li>\n<\/ul>\n<a href="#fnref-n" data-footnote-backref[^>]*>↩<\/a>\n<\/li>/);
});

test("notes are numbered by their first reference in the text, not by where they are defined", async () => {
  const body = await renderBody("[^1]: See also [^2].\n[^2]: Second.\n\nBody cites [^1] only.\n");
  assert.match(body, /<p>Body cites <sup><a href="#fn-1" id="fnref-1" [^>]*>1<\/a><\/sup> only.<\/p>/);
  const items = [...body.matchAll(/<li id="(fn-[^"]*)">/g)].map((match) => match[1]);
  assert.deepEqual(items, ["fn-1", "fn-2"]);
  assert.match(body, /See also <sup><a href="#fn-2" id="fnref-2" [^>]*>2<\/a><\/sup>/);
  assert.match(body, /<p>Second. <a href="#fnref-2" data-footnote-backref aria-label="Back to reference 2">/);
});

test("a note cited only from a note that is not listed is not listed either", async () => {
  const body = await renderBody("Text [^a].\n\n[^a]: A.\n[^b]: B refers to [^c].\n[^c]: C.\n");
  const items = [...body.matchAll(/<li id="(fn-[^"]*)">/g)].map((match) => match[1]);
  assert.deepEqual(items, ["fn-a"]);
  assert.doesNotMatch(body, /fnref-c/);
});

test("a long line of unclosed reference openers renders quickly", async () => {
  const start = Date.now();
  const body = await renderBody(`${"[^".repeat(60000)}\n`);
  assert.ok(Date.now() - start < 2000, `took ${Date.now() - start} ms`);
  assert.ok(body.startsWith("<!--line:1--><p>[^[^"));
});

test("unreferenced notes are dropped and references without a note stay text", async () => {
  const body = await renderBody("Missing[^nope] here.\n\n[^unused]: Never referenced.\n");
  assert.match(body, /<p>Missing\[\^nope\] here.<\/p>/);
  assert.doesNotMatch(body, /Never referenced|<section/);
});

function ids(body) {
  return [...body.matchAll(/ id="([^"]*)"/g)].map((match) => match[1]);
}

test("every footnote reference has an id of its own, and each back link points at its reference", async () => {
  const body = await renderBody("a[^x] b[^x] c[^x-2] d[^x-2]\n\n[^x]: X\n[^x-2]: Y\n");
  const references = [...body.matchAll(/<a href="#(fn-[^"]*)" id="([^"]*)" data-footnote-ref/g)];
  const referenceIds = references.map((match) => match[2]);
  assert.equal(new Set(referenceIds).size, 4, referenceIds.join(" "));
  assert.equal(new Set(ids(body)).size, ids(body).length, ids(body).join(" "));
  for (const [, note, content] of body.matchAll(/<li id="([^"]*)">([\s\S]*?)<\/li>/g)) {
    const backLinks = [...content.matchAll(/<a href="#([^"]*)" data-footnote-backref/g)].map((match) => match[1]);
    const ownReferences = references.filter((match) => match[1] === note).map((match) => match[2]);
    assert.deepEqual(backLinks, ownReferences, note);
  }
});

test("a heading does not take an id the footnotes use", async () => {
  const label = await renderBody("[^named]\n\n[^named]: # Footnote label\n");
  assert.deepEqual(ids(label), ["fnref-named", "footnote-label", "fn-named", "footnote-label-1"]);
  const note = await renderBody("# fn-a\n\n# fnref-a-2\n\ntext [^a] and [^a]\n\n[^a]: note\n");
  assert.deepEqual(ids(note), ["fn-a-1", "fnref-a-2-1", "fnref-a", "fnref-a-2", "footnote-label", "fn-a"]);
});

test("references in an alert and in a listed note are numbered in reading order", async () => {
  const body = await renderBody("> [!NOTE]\n> See[^b].\n\nThen[^a].\n\n[^a]: A, with[^c].\n[^b]: B.\n[^c]: C.\n");
  const numbers = [...body.matchAll(/href="#fn-(\w)"[^>]*>(\d)</g)].map((match) => `${match[1]}${match[2]}`);
  assert.deepEqual(numbers, ["b1", "a2", "c3"]);
  assert.deepEqual([...body.matchAll(/<li id="fn-(\w)">/g)].map((match) => match[1]), ["b", "a", "c"]);
});

test("a heading keeps an id that the document's footnotes do not use", async () => {
  assert.deepEqual(ids(await renderBody("# Footnote label\n\n# fn-a\n")), ["footnote-label", "fn-a"]);
  const unused = await renderBody("# fn-b\n\n# fn-a\n\n# fnref-a-2\n\ntext [^a]\n\n[^a]: note\n\n[^b]: unused\n");
  assert.deepEqual(ids(unused), ["fn-b", "fn-a-1", "fnref-a-2", "fnref-a", "footnote-label", "fn-a"]);
});

function backLinkTargets(body) {
  return [...body.matchAll(/<a href="#([^"]*)" data-footnote-backref/g)].map((match) => match[1]);
}

test("a reference in an image's alt text is left out of the alt text and gets no back link, as on GitHub", async () => {
  const body = await renderBody("![see [^a]](x.png)\n\n[^a]: note\n");
  assert.match(body, /<img src="x.png" alt="see ">/);
  assert.match(body, /<li id="fn-a">\n<p>note<\/p>\n<\/li>/);
  assert.deepEqual(backLinkTargets(body), []);
});

test("a reference in alt text still numbers its note, and the note links back to its other references", async () => {
  const body = await renderBody("![see [^a]](x.png) and [^b] and text[^a]\n\n[^a]: A\n[^b]: B\n");
  const numbers = [...body.matchAll(/href="#fn-(\w)"[^>]*>(\d)</g)].map((match) => `${match[1]}${match[2]}`);
  assert.deepEqual(numbers, ["b2", "a1"]);
  const targets = backLinkTargets(body);
  assert.equal(targets.length, 2);
  for (const target of targets) assert.ok(ids(body).includes(target), target);
});
