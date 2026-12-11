const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

const flowchart = "```mermaid\ngraph TD\n  A --> B\n```\n";

// A diagram function that records its calls and answers with `answer`.
function recordingDiagram(answer) {
  const calls = [];
  const diagram = async (code, scheme) => {
    calls.push(`${scheme}:${code}`);
    return answer(code, scheme);
  };
  return { diagram, calls };
}

function rendererWith(diagram) {
  const render = createRenderer({ highlight: fakeHighlighter().highlight, diagram });
  return (source, scheme = "dark") => render(source, "test", { ...colors, scheme });
}

test("a diagram drawn before for the same scheme is not drawn again and shows the same", async () => {
  const { diagram, calls } = recordingDiagram(async (code, scheme) => `<svg viewBox="0 0 10 10">${scheme}</svg>`);
  const render = rendererWith(diagram);
  const first = await render(flowchart);
  const second = await render(flowchart);
  assert.deepEqual(calls, ["dark:graph TD\n  A --> B"]);
  assert.equal(second, first);
  assert.match(second, /<div class="mermaid"><img /);
  await render(flowchart, "light");
  assert.deepEqual(calls, ["dark:graph TD\n  A --> B", "light:graph TD\n  A --> B"]);
});

test("a diagram that could not be drawn is drawn again on the next render", async () => {
  const answers = [async () => null, async () => Promise.reject(new Error("broken")), async () => "<div>not svg</div>"];
  for (const answer of answers) {
    const { diagram, calls } = recordingDiagram(answer);
    const render = rendererWith(diagram);
    await render(flowchart);
    const page = await render(flowchart);
    assert.equal(calls.length, 2);
    assert.match(page, /<code class="language-mermaid">/);
  }
});

test("renderers do not share drawn diagrams", async () => {
  const { diagram, calls } = recordingDiagram(async () => "<svg/>");
  await rendererWith(diagram)(flowchart);
  await rendererWith(diagram)(flowchart);
  assert.equal(calls.length, 2);
});
