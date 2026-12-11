// Seeded edits of a Markdown document, as a writer makes them between two saves.

// mulberry32: the same seed gives the same numbers.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EDITS = ["insert", "delete", "change", "move", "duplicate", "first", "last", "none"];

// The document with one edit of its paragraphs (runs of text between blank lines), and the edit's name. A paragraph
// `fixed` holds is not deleted, moved or duplicated, so the tags of a raw element that spans paragraphs stay paired.
function edit(source, next, fixed = () => false) {
  const chunks = source.split(/\n\n/);
  const pick = () => Math.floor(next() * chunks.length);
  const pickFree = () => {
    const free = chunks.flatMap((chunk, at) => (fixed(chunk) ? [] : [at]));
    return free[Math.floor(next() * free.length)];
  };
  const kind = EDITS[Math.floor(next() * EDITS.length)];
  switch (kind) {
    case "insert":
      chunks.splice(pick(), 0, `A new paragraph ${Math.floor(next() * 1000)}.`);
      break;
    case "delete":
      if (chunks.length > 1) chunks.splice(pickFree(), 1);
      break;
    case "change": {
      const at = pick();
      chunks[at] = `${chunks[at]} changed`;
      break;
    }
    case "move": {
      const [moved] = chunks.splice(pickFree(), 1);
      chunks.splice(pick(), 0, moved);
      break;
    }
    case "duplicate": {
      const at = pickFree();
      chunks.splice(at, 0, chunks[at]);
      break;
    }
    case "first":
      chunks[0] = `Start ${Math.floor(next() * 1000)}\n\n${chunks[0]}`;
      break;
    case "last":
      chunks[chunks.length - 1] = `${chunks[chunks.length - 1]}\n\nEnd ${Math.floor(next() * 1000)}.`;
      break;
  }
  return { kind, source: chunks.join("\n\n") };
}

const ORDINARY = [
  () => "A paragraph with *emphasis*.",
  (n) => `## Heading ${n}`,
  () => "- one\n- two",
  () => "```js\nconst x = 1;\n```",
  () => "> quoted",
  (n) => `Text ${n} with <b>bold</b> inside.`,
];

// Raw elements that hold the Markdown blocks between their tags, each a function of the blocks inside.
const SPANS = [
  (inner) => `<div align="center">\n\n${inner}\n\n</div>`,
  (inner) => `<details>\n<summary>More</summary>\n\n${inner}\n\n</details>`,
  (inner) => `<blockquote>\n\n${inner}\n\n</blockquote>`,
  (inner) => `<table>\n<tr><td>\n\n${inner}\n\n</td></tr>\n</table>`,
];

// A document that mixes ordinary blocks with raw elements spanning blocks, some nested, some in a row.
function spanningDocument(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const ordinary = () => pick(ORDINARY)(Math.floor(next() * 1000));
  const blocks = (count) => Array.from({ length: count }, ordinary).join("\n\n");
  const chunks = [];
  for (let index = 0; index < 8; index++) {
    const roll = next();
    if (roll < 0.4) chunks.push(ordinary());
    else if (roll < 0.7) chunks.push(pick(SPANS)(blocks(1 + Math.floor(next() * 3))));
    else if (roll < 0.85) chunks.push(pick(SPANS)(`${ordinary()}\n\n${pick(SPANS)(blocks(2))}`));
    else chunks.push(pick(SPANS)(blocks(1)), pick(SPANS)(blocks(2)));
  }
  return `${chunks.join("\n\n")}\n`;
}

module.exports = { random, edit, spanningDocument };
