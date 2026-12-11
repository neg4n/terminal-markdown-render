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

// The document with one edit of its paragraphs (runs of text between blank lines), and the edit's name.
function edit(source, next) {
  const chunks = source.split(/\n\n/);
  const pick = () => Math.floor(next() * chunks.length);
  const kind = EDITS[Math.floor(next() * EDITS.length)];
  switch (kind) {
    case "insert":
      chunks.splice(pick(), 0, `A new paragraph ${Math.floor(next() * 1000)}.`);
      break;
    case "delete":
      if (chunks.length > 1) chunks.splice(pick(), 1);
      break;
    case "change": {
      const at = pick();
      chunks[at] = `${chunks[at]} changed`;
      break;
    }
    case "move": {
      const [moved] = chunks.splice(pick(), 1);
      chunks.splice(pick(), 0, moved);
      break;
    }
    case "duplicate": {
      const at = pick();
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

module.exports = { random, edit };
