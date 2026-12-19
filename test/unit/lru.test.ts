import { describe, expect, it } from "vitest";

import { createLru, createRenderCache, Renders, textLength } from "../../src/lru";

describe("LRU", () => {
  const lru = () => createLru<string, string>({ budget: 10, measure: textLength });

  it("drops the least recently used entries once over its budget", () => {
    const cache = lru();
    cache.set("a", "1111");
    cache.set("b", "2222");
    expect(cache.get("a")).toBe("1111");
    cache.set("c", "3333");
    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual(["1111", undefined, "3333"]);
  });

  it("keeps nothing larger than its budget and leaves the rest", () => {
    const cache = lru();
    cache.set("a", "1");
    cache.set("big", "x".repeat(20));
    expect([cache.get("a"), cache.get("big")]).toEqual(["1", undefined]);
  });

  it("measures a key set again by its new value", () => {
    const cache = lru();
    cache.set("a", "1".repeat(8));
    cache.set("a", "1");
    cache.set("b", "2".repeat(6));
    expect([cache.get("a"), cache.get("b")]).toEqual(["1", "222222"]);
  });
});

describe("render cache", () => {
  it("keeps what a render in progress uses even over the budget, and lets it go once a newer render finishes", () => {
    const renders = new Renders();
    const cache = createRenderCache<string, string>({ budget: 4, measure: textLength, renders });
    const first = renders.begin();
    cache.set("a", "111", first);
    cache.set("b", "222", first);
    expect([cache.get("a", first), cache.get("b", first)]).toEqual(["111", "222"]);
    renders.end(first, true);
    const second = renders.begin();
    cache.set("c", "333", second);
    renders.end(second, true);
    expect(cache.get("c", second)).toBe("333");
    expect([cache.get("a", second), cache.get("b", second)]).toContain(undefined);
  });
});
