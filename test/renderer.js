const { createRenderer } = require("../dist/render.js");

const colors = {
  bg: "#000000",
  fg: "#ffffff",
  muted: "#888888",
  accent: "#0000ff",
  hairline: "#444444",
  field: "#111111",
  red: "#ff0000",
  green: "#00ff00",
  yellow: "#ffff00",
  magenta: "#ff00ff",
  cyan: "#00ffff",
  scheme: "dark",
};

function fakeHighlighter() {
  const calls = [];
  const batches = [];
  async function highlight(codes) {
    calls.push(...codes);
    batches.push([...codes]);
    return codes.map((code) => {
      const word = /^\w+/.exec(code);
      return word ? [{ type: "keyword", start: 0, end: word[0].length }] : [];
    });
  }
  return { highlight, calls, batches };
}

async function renderBody(source, highlight = fakeHighlighter().highlight) {
  const html = await createRenderer({ highlight })(source, "test", colors);
  const main = /<main>([\s\S]*)<\/main>/.exec(html);
  if (!main) throw new Error(`no <main> in the rendered page: ${html}`);
  return main[1];
}

function withoutButtons(html) {
  return html
    .replace(/<a class="anchor" [^>]*>[\s\S]*?<\/a>/g, "")
    .replace(/<div class="code-block">(<pre>[\s\S]*?<\/pre>)<a class="copy" [^>]*>[\s\S]*?<\/a><\/div>/g, "$1");
}

function pageThatCannotBePatched(body) {
  return `<div>\n\n*a*</b>\n\n${body}`;
}

async function katexCalls(run, label) {
  const katex = (await import("katex")).default;
  const calls = [];
  const original = katex.renderToString;
  katex.renderToString = (tex, options) => {
    calls.push(label(tex, options.displayMode));
    return original(tex, options);
  };
  try {
    await run();
  } finally {
    katex.renderToString = original;
  }
  return calls;
}

module.exports = { colors, fakeHighlighter, katexCalls, pageThatCannotBePatched, renderBody, withoutButtons };
