const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter, fileUrl } = require("./renderer");

async function render(source, options, scheme = "dark") {
  const html = await createRenderer({ fileUrl, ...options })(source, "test", { ...colors, scheme });
  return /<body><main>([\s\S]*)<\/main>/.exec(html)[1];
}

const flowchart = "```mermaid\ngraph TD\n  A --> B\n```\n";

test("a Mermaid block shows the SVG its diagram function returns, drawn for the terminal's scheme", async () => {
  const calls = [];
  const diagram = async (code, scheme) => {
    calls.push({ code, scheme });
    return '<svg id="d"><style>#d{fill:red}</style><g/></svg>';
  };
  const body = await render(flowchart, { highlight: fakeHighlighter().highlight, diagram }, "light");
  assert.deepEqual(calls, [{ code: "graph TD\n  A --> B", scheme: "light" }]);
  assert.equal(body, '<!--line:1--><div class="mermaid"><svg id="d"><style>#d{fill:red}</style><g/></svg></div>\n<!--line:5-->');
});

test("diagrams and code blocks are worked through one at a time in document order", async () => {
  const order = [];
  let running = 0;
  const track = (name) => async () => {
    running += 1;
    order.push({ name, running });
    await new Promise((resolve) => setTimeout(resolve, 1));
    running -= 1;
  };
  const highlight = async (code) => (await track(code)(), []);
  const diagram = async (code) => (await track(code)(), "<svg/>");
  const source = "```js\none\n```\n\n```mermaid\ntwo\n```\n\n> ```js\n> three\n> ```\n\n- ```mermaid\n  four\n  ```\n";
  await render(source, { highlight, diagram });
  assert.deepEqual(order, ["one", "two", "three", "four"].map((name) => ({ name, running: 1 })));
});

test("a diagram that cannot be drawn, or no diagram function, leaves a plain code block", async () => {
  const { highlight, calls } = fakeHighlighter();
  const plain = /^<!--line:1--><div class="code-block"><pre><code class="language-mermaid">graph TD\n {2}A --&gt; B\n<\/code><\/pre><a class="copy"/;
  for (const diagram of [async () => null, async () => Promise.reject(new Error("broken")), undefined]) {
    const body = await render(flowchart, { highlight, diagram });
    assert.match(body, plain);
    assert.doesNotMatch(body, /class="mermaid"/);
  }
  assert.deepEqual(calls, []);
});

test("one failing diagram does not keep the others from showing", async () => {
  const diagram = async (code) => {
    if (code === "bad") throw new Error("syntax");
    return `<svg>${code}</svg>`;
  };
  const body = await render("```mermaid\nbad\n```\n\n```mermaid\ngood\n```\n", { highlight: fakeHighlighter().highlight, diagram });
  assert.match(body, /<code class="language-mermaid">bad\n<\/code>/);
  assert.match(body, /<div class="mermaid"><svg>good<\/svg><\/div>/);
});

test("a diagram is centred and scales down to the page width", async () => {
  const html = await createRenderer({ highlight: fakeHighlighter().highlight, fileUrl })("", "test", colors);
  const style = /<style>([\s\S]*)<\/style>/.exec(html)[1];
  assert.match(style, /\.mermaid \{[^}]*text-align: center;/);
  assert.match(style, /\.mermaid svg \{ max-width: 100%; height: auto; \}/);
});
