const assert = require("node:assert/strict");
const { test } = require("node:test");

const { renderBody, withoutButtons } = require("./renderer");

test("elements and attributes GitHub keeps stay as written", async () => {
  const source = [
    '<details open><summary>More</summary>Press <kbd>Ctrl</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <mark>m</mark></details>',
    "",
    '<picture><source media="(prefers-color-scheme: dark)" srcset="dark.png"><img alt="logo" src="light.png" width="100" height="50" align="right"></picture>',
    "",
    '<video src="v.mp4" controls width="300"></video>',
    "",
    '<div id="custom"><a name="anchor"></a><a href="#anchor">jump</a></div>',
  ].join("\n");
  const body = await renderBody(source);
  assert.ok(body.includes("<details open><summary>More</summary>Press <kbd>Ctrl</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <mark>m</mark></details>"));
  assert.ok(
    body.includes(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="dark.png">' +
        '<img alt="logo" src="light.png" width="100" height="50" align="right"></picture>',
    ),
  );
  assert.ok(body.includes('<video src="v.mp4" controls width="300"></video>'));
  assert.ok(body.includes('<div id="custom"><a name="anchor"></a><a href="#anchor">jump</a></div>'));
});

test("style, class, data and event attributes are dropped", async () => {
  const body = await renderBody(
    '<div id="x" class="foo" style="color:red" data-x="1" onclick="alert(1)">attrs</div>\n\n' +
      '<a href="https://example.com" target="_blank" rel="noopener" onmouseover="x()">link</a>\n',
  );
  assert.ok(body.includes('<div id="x">attrs</div>'));
  assert.ok(body.includes('<a href="https://example.com">link</a>'));
});

test("elements GitHub drops are removed and their text kept", async () => {
  const body = await renderBody(
    '<input type="checkbox" checked> raw input <button>btn</button> <form><input type="text">in form</form>\n\n' +
      '<audio src="a.mp3" controls>audio text</audio>\n\n' +
      '<svg width="10"><rect width="10"/>svg text</svg>\n\n' +
      '<object data="x.svg">object text</object><embed src="x.swf">\n\n' +
      "<center>old</center> <font color=\"red\">font</font> <abbr title=\"t\">ABR</abbr>\n",
  );
  assert.doesNotMatch(body, /<(input|button|form|audio|svg|rect|object|embed|center|font|abbr)\b/);
  for (const text of ["raw input", "btn", "in form", "audio text", "svg text", "object text", "old", "font", "ABR"]) {
    assert.ok(body.includes(text), text);
  }
});

test("javascript, vbscript and data URLs are removed from links and sources, also when encoded", async () => {
  const source = [
    '<a href="javascript:alert(1)">a</a>',
    '<a href="&#106;avascript:alert(1)">b</a>',
    '<a href="java&Tab;script:alert(1)">c</a>',
    "<a href='VBScript:x'>d</a>",
    '<img src="data:image/png;base64,iVBORw0KGgo=" alt="e">',
    '<img src="&#x64;ata:image/png;base64,iVBORw0KGgo=" alt="f">',
    '<picture><source srcset="ok.png 1x, data:image/png;base64,AAAA 2x"></picture>',
    '<a href="https://example.com/ok">g</a>',
  ].join("\n");
  const body = await renderBody(source);
  assert.ok(body.includes("<a>a</a>\n<a>b</a>\n<a>c</a>\n<a>d</a>\n"));
  assert.ok(body.includes('<img alt="e">\n<img alt="f">\n<picture><source></picture>'));
  assert.ok(body.includes('<a href="https://example.com/ok">g</a>'));
});

test("an opening tag and its closing tag in separate blocks keep the Markdown between them", async () => {
  const body = withoutButtons(await renderBody('<div align="center">\n\n# Title\n\n</div>\n'));
  assert.equal(body, '<!--line:1--><div align="center"><!--line:3--><h1 id="title">Title</h1>\n<!--line:5--></div>\n<!--line:6-->');
});

test("attribute values with brackets and quotes, and upper-case names, are written safely", async () => {
  const body = await renderBody(
    `<img alt="a > b" title='say "hi"' src="x.png">\n\n<DIV ALIGN="center" STYLE="color:red">t</DIV>\n`,
  );
  assert.ok(body.includes('<img alt="a > b" title="say &quot;hi&quot;" src="x.png">'));
  assert.ok(body.includes('<div align="center">t</div>'));
});

test("a tag or attribute left open at the end of a block shows as text and the page after it renders", async () => {
  const tag = withoutButtons(await renderBody('<div>\n<img src="x.png"\n\n# After\n'));
  assert.match(tag, /<div>\n&lt;img src="x.png"<!--line:4--><h1 id="after">After<\/h1>/);
  const attribute = await renderBody('<div>\n<span title="open\n\nnext paragraph\n');
  assert.match(attribute, /<div>\n&lt;span title="open<!--line:4--><p>next paragraph<\/p>/);
  const closing = await renderBody("<div>\ntext </div x\n\nnext paragraph\n");
  assert.match(closing, /<div>\ntext &lt;\/div x<!--line:4--><p>next paragraph<\/p>/);
});

test("comments in the source are dropped, a line-marker comment too", async () => {
  const body = await renderBody("<!-- secret -->\n\ntext <!-- inline --> more\n\n<!--line:99-->\n");
  assert.doesNotMatch(body, /secret|inline|line:99/);
  assert.match(body, /<p>text  more<\/p>/);
  assert.deepEqual([...body.matchAll(/<!--line:(\d+)-->/g)].map((match) => match[1]), ["1", "3", "5", "6"]);
});

test("the renderer's own markup is not filtered", async () => {
  const body = await renderBody("> [!NOTE]\n> body\n\n- [x] done\n");
  assert.match(body, /^<!--line:1--><div class="markdown-alert markdown-alert-note">/);
  assert.match(body, /<span class="markdown-alert-icon"><svg [^>]*><path d="/);
  assert.match(body, /<!--line:4--><ul>\n<li><input checked="" disabled="" type="checkbox">/);
});

test("raw HTML cannot take an id or name the page uses for itself", async () => {
  const body = await renderBody('<a id="tmr.outline"></a><a name="tmr.x">n</a><span id="tmr-ok">s</span>\n');
  assert.ok(body.includes('<a></a><a>n</a><span id="tmr-ok">s</span>'), body);
});

test("a raw link to #user-content-name points at #name, as a Markdown link does", async () => {
  const body = await renderBody('<a href="#user-content-usage">usage</a>\n');
  assert.ok(body.includes('<a href="#usage">usage</a>'), body);
});
