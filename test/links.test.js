const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Renderer } = require("marked");

const { renderBody } = require("./renderer");

function paragraphs(body) {
  return [...body.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((match) => match[1]);
}

test("a link to a javascript:, vbscript: or data: URL keeps its text and loses the link", async () => {
  const body = await renderBody("[js](javascript:alert(1)) [data](data:text/html,<b>x</b>) [vbs](vbscript:x)\n");
  assert.deepEqual(paragraphs(body), ["js data vbs"]);
});

test("scheme detection ignores case, leading whitespace and control characters", async () => {
  const sources = [
    "[a](JaVaScRiPt:alert(1))",
    "[a](<java\tscript:alert(1)>)",
    "[a](java&#9;script:alert(1))",
    "[a](java&#10;script:alert(1))",
    "[a](&#32;javascript:alert(1))",
    "[a](&#1;javascript:alert(1))",
    "[a](DATA:text/html,x)",
    "[a][ref]\n\n[ref]: javascript:alert(1)",
  ];
  for (const source of sources) {
    const body = await renderBody(source + "\n");
    assert.equal(paragraphs(body)[0], "a", source);
  }
});

test("an autolink to a javascript: URL shows as text", async () => {
  const body = await renderBody("<javascript:alert(3)>\n");
  assert.deepEqual(paragraphs(body), ["javascript:alert(3)"]);
});

test("an image with a javascript: or data: URL keeps its alt text and loses its source", async () => {
  const body = await renderBody('![img data](data:image/png;base64,iVBORw0KGgo= "A title") ![x](JavaScript:alert(2))\n');
  assert.deepEqual(paragraphs(body), ['<img alt="img data" title="A title"> <img alt="x">']);
});

test("marked writes an image given an empty URL with its src first, which the renderer takes off", () => {
  const image = new Renderer().image({ type: "image", raw: "", href: "", title: "A title", text: "x" });
  assert.equal(image, '<img src="" alt="x" title="A title">');
});

test("a bare ftp:// URL is plain text", async () => {
  const body = await renderBody("see ftp://example.net and https://example.com\n");
  assert.deepEqual(paragraphs(body), ['see ftp://example.net and <a href="https://example.com">https://example.com</a>']);
});

test("a link to #user-content-name points at #name", async () => {
  const body = await renderBody("[to heading](#target) [prefixed](#user-content-target)\n\n## Target\n");
  assert.deepEqual(paragraphs(body), ['<a href="#target">to heading</a> <a href="#target">prefixed</a>']);
});

test("relative, anchor, http, https, mailto and md links and images are kept", async () => {
  const hrefs = ["docs/guide.md", "#usage", "http://example.com/a", "https://example.com/b", "mailto:me@example.com", "md://local/readme.md"];
  const source = hrefs.map((href) => `[x](${href}) ![y](${href})`).join("\n") + "\n";
  const body = await renderBody(source);
  for (const href of hrefs) {
    assert.ok(body.includes(`<a href="${href}">x</a>`), href);
    assert.ok(body.includes(`<img src="${href}" alt="y">`), href);
  }
});
