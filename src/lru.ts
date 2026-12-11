export interface Lru<Key, Value> {
  // The value, which becomes the most recently used, or undefined.
  get(key: Key): Value | undefined;
  set(key: Key, value: Value): void;
}

interface LruOptions<Key, Value> {
  // The most the sizes of the kept entries add up to.
  budget: number;
  // The size of an entry, in whatever unit the budget is in.
  measure(key: Key, value: Value): number;
}

// The size of an entry whose key and value are both text: a long key takes as much memory as a long value.
export function textLength(key: string, value: string): number {
  return key.length + value.length;
}

interface Entry<Value> {
  value: Value;
  size: number;
}

// Keeps the most recently used entries within the budget, dropping the least recently used first. An entry larger
// than the whole budget is not kept. A Map iterates in insertion order, so a used entry is moved to its end.
export function createLru<Key, Value>({ budget, measure }: LruOptions<Key, Value>): Lru<Key, Value> {
  const entries = new Map<Key, Entry<Value>>();
  let total = 0;
  const remove = (key: Key): void => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    total -= entry.size;
  };
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      remove(key);
      const size = measure(key, value);
      if (size > budget) return;
      entries.set(key, { value, size });
      total += size;
      for (const oldest of entries.keys()) {
        if (total <= budget) break;
        remove(oldest);
      }
    },
  };
}

export interface TextSet {
  has(text: string): boolean;
  add(text: string): void;
}

// Texts whose lengths add up to at most `budget`, the least recently used dropped first.
export function createTextSet(budget: number): TextSet {
  const texts = createLru<string, true>({ budget, measure: (text) => text.length });
  return {
    has: (text) => texts.get(text) !== undefined,
    add: (text) => texts.set(text, true),
  };
}
