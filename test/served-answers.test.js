const assert = require("node:assert/strict");
const { test } = require("node:test");

const { ServedAnswers } = require("../dist/served.js");

test("the first answer of each navigation is kept, and of the others the newest four", () => {
  const served = new ServedAnswers();
  served.remember("a.md", 1, "first", 0);
  for (let generation = 2; generation <= 7; generation++) served.remember("a.md", generation, `other ${generation}`, 0);
  served.remember("a.md", 8, "first of the next navigation", 1);
  const answers = served.take("a.md");
  assert.equal(answers.stamped(1), "first");
  assert.equal(answers.stamped(2), undefined);
  assert.equal(answers.stamped(3), undefined);
  assert.equal(answers.stamped(4), "other 4");
  assert.equal(answers.stamped(7), "other 7");
  assert.equal(answers.stamped(8), "first of the next navigation");
});

test("taking one file's answers forgets every file's", () => {
  const served = new ServedAnswers();
  served.remember("a.md", 1, "a", 0);
  served.remember("b.md", 2, "b", 0);
  assert.equal(served.take("a.md").stamped(1), "a");
  assert.equal(served.take("b.md").stamped(2), undefined);
  served.remember("a.md", 3, "again", 0);
  assert.equal(served.take(null).stamped(3), undefined);
});
