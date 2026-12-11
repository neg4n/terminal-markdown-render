const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// A document with every kind of block the renderer treats specially, with a fake highlighter and diagram function.
const SOURCE = fs.readFileSync(path.join(__dirname, "fixtures", "mixed.md"), "utf8");

const KEYWORDS = new Set(["const", "function", "return", "def"]);

// Spans for keywords, strings and numbers. Code with `nested` gets none, as a timed-out highlighter call gives.
function spansFor(code) {
  if (code.includes("nested")) return [];
  const spans = [];
  for (const match of code.matchAll(/"[^"\n]*"|\b\d+\b|\b\w+\b/g)) {
    const type = match[0].startsWith('"') ? "string" : /^\d/.test(match[0]) ? "number" : KEYWORDS.has(match[0]) ? "keyword" : "plain";
    spans.push({ type, start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

async function highlight(codes) {
  return codes.map(spansFor);
}

async function diagram(code, scheme) {
  if (code.includes("bad")) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" width="100%"><text>${scheme}: ${code.length}</text></svg>`;
}

// The page with the stylesheet replaced by its hash: KaTeX's embedded fonts make it hundreds of kilobytes.
function comparable(page) {
  return page.replace(/<style>([\s\S]*?)<\/style>/, (_, css) => {
    return `<style sha256="${crypto.createHash("sha256").update(css).digest("hex")}"></style>`;
  });
}

module.exports = { comparable, diagram, highlight, SOURCE };
