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

// Marks the first word of each code block as a keyword. Records every code block it was given in `calls`, and the
// code blocks of each call in `batches`.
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

// Renders a document and returns the contents of <main>: the document without the page's controls.
async function renderBody(source, highlight = fakeHighlighter().highlight) {
  const html = await createRenderer({ highlight })(source, "test", colors);
  const main = /<body><main>([\s\S]*)<\/main>/.exec(html);
  if (!main) throw new Error(`no <main> in the rendered page: ${html}`);
  return main[1];
}

// The rendered page without heading permalinks and code block copy buttons, for tests about something else.
function withoutButtons(html) {
  return html
    .replace(/<a class="anchor" [^>]*>[\s\S]*?<\/a>/g, "")
    .replace(/<div class="code-block">(<pre>[\s\S]*?<\/pre>)<a class="copy" [^>]*>[\s\S]*?<\/a><\/div>/g, "$1");
}

module.exports = { colors, fakeHighlighter, renderBody, withoutButtons };
