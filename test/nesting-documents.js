function growingQuote(depth) {
  return Array.from({ length: depth }, (_, i) => `${">".repeat(i + 1)} a`).join("\n") + "\n";
}

function listChain(depth) {
  return Array.from({ length: depth }, (_, i) => `${" ".repeat(2 * i)}- a`).join("\n") + "\n";
}

function fenceInListChain(depth) {
  const indent = " ".repeat(2 * depth);
  return `${listChain(depth)}${indent}\`\`\`\n${indent}code\n${indent}\`\`\`\n`;
}

function mixed(depth) {
  const markers = Array.from({ length: depth }, (_, i) => (i % 2 === 0 ? "> " : "- ")).join("");
  return `${markers}a\n`;
}

function nestedNotes(depth) {
  return `${"[^a]: ".repeat(depth)}x\n\ny[^a]\n`;
}

function lazyList(lines) {
  return Array.from({ length: lines }, (_, i) => `> - a${i}\nb${i}`).join("\n") + "\n";
}

const NESTED_TO_DEPTH = { growingQuote, listChain, fenceInListChain, mixed, nestedNotes };

module.exports = { NESTED_TO_DEPTH, ...NESTED_TO_DEPTH, lazyList };
