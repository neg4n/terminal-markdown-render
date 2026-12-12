const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createLru, createRenderCache, createTextSet, Renders } = require("../dist/lru.js");

function lengthLru(budget) {
  return createLru({ budget, measure: (_key, value) => value.length });
}

test("a value set is got back", () => {
  const lru = lengthLru(10);
  lru.set("a", "one");
  assert.equal(lru.get("a"), "one");
  assert.equal(lru.get("b"), undefined);
});

test("over the budget, the least recently set entries go first", () => {
  const lru = lengthLru(10);
  lru.set("a", "xxxx");
  lru.set("b", "xxxx");
  lru.set("c", "xxxx");
  assert.equal(lru.get("a"), undefined);
  assert.equal(lru.get("b"), "xxxx");
  assert.equal(lru.get("c"), "xxxx");
});

test("getting an entry makes it the most recently used", () => {
  const lru = lengthLru(10);
  lru.set("a", "xxxx");
  lru.set("b", "xxxx");
  lru.get("a");
  lru.set("c", "xxxx");
  assert.equal(lru.get("a"), "xxxx");
  assert.equal(lru.get("b"), undefined);
});

test("an entry larger than the budget is not kept and leaves the others", () => {
  const lru = lengthLru(10);
  lru.set("a", "xxxx");
  lru.set("big", "x".repeat(11));
  assert.equal(lru.get("big"), undefined);
  assert.equal(lru.get("a"), "xxxx");
});

test("setting a key again replaces its value and its size", () => {
  const lru = lengthLru(10);
  lru.set("a", "xxxxxxxx");
  lru.set("a", "x");
  lru.set("b", "xxxxxxxx");
  assert.equal(lru.get("a"), "x");
  assert.equal(lru.get("b"), "xxxxxxxx");
  lru.set("a", "x".repeat(11));
  assert.equal(lru.get("a"), undefined);
});

test("the measure sees the key too", () => {
  const lru = createLru({ budget: 6, measure: (key, value) => key.length + value.length });
  lru.set("abc", "abc");
  lru.set("d", "e");
  assert.equal(lru.get("abc"), undefined);
  assert.equal(lru.get("d"), "e");
});

test("a text set keeps the texts most recently used within its budget of characters", () => {
  const set = createTextSet(10);
  set.add("aaaa");
  set.add("bbbb");
  assert.ok(set.has("aaaa"));
  set.add("cccc");
  assert.deepEqual([set.has("aaaa"), set.has("bbbb"), set.has("cccc")], [true, false, true]);
});

test("a render that fails keeps nothing, and leaves kept what the last finished render used", () => {
  const renders = new Renders();
  const cache = createRenderCache({ budget: 0, measure: (_key, value) => value.length, renders });
  const finished = renders.begin();
  cache.set("a", "used", finished);
  renders.end(finished, true);
  const failed = renders.begin();
  cache.set("b", "tried", failed);
  renders.end(failed, false);
  const reading = renders.begin();
  assert.equal(cache.get("a", reading), "used");
  assert.equal(cache.get("b", reading), undefined);
});
