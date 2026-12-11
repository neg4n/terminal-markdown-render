export interface Lru<Key, Value> {
  // The value, which becomes the most recently used, or undefined. With `use`, the render of that id uses it.
  get(key: Key, use?: number): Value | undefined;
  set(key: Key, value: Value, use?: number): void;
}

interface LruOptions<Key, Value> {
  // The most the sizes of the kept entries add up to, the entries `renders` keeps aside.
  budget: number;
  // The size of an entry, in whatever unit the budget is in.
  measure(key: Key, value: Value): number;
  renders?: Renders;
}

// The size of an entry whose key and value are both text: a long key takes as much memory as a long value.
export function textLength(key: string, value: string): number {
  return key.length + value.length;
}

// The renders in progress and the one that finished last. A cache keeps every entry they use, whatever its budget,
// so a document whose formulas or code exceed a budget finds all of them on its next render.
export class Renders {
  #next = 0;
  readonly #active = new Set<number>();
  #latest: number | undefined;
  readonly #caches = new Set<() => void>();

  // The id of a new render, which keeps what it uses until it ends.
  begin(): number {
    this.#next += 1;
    this.#active.add(this.#next);
    return this.#next;
  }

  // A render that finished keeps what it used until the next one finishes; one that failed keeps nothing.
  end(id: number, finished: boolean): void {
    if (!this.#active.delete(id)) return;
    if (finished) this.#latest = id;
    for (const release of this.#caches) release();
  }

  keeps(id: number): boolean {
    return this.#active.has(id) || id === this.#latest;
  }

  // `release` runs each time a render ends, so the cache can let go of what nothing keeps any more.
  watch(release: () => void): void {
    this.#caches.add(release);
  }
}

interface Entry<Value> {
  value: Value;
  size: number;
  // The renders that used the entry and may still keep it.
  users: number[];
}

// Keeps the most recently used entries within the budget, dropping the least recently used first. An entry larger
// than the whole budget is not kept, unless a render keeps it. A Map iterates in insertion order, so a used entry
// is moved to its end. Entries a render keeps are held apart, outside the budget, until no render keeps them.
export function createLru<Key, Value>({ budget, measure, renders }: LruOptions<Key, Value>): Lru<Key, Value> {
  const entries = new Map<Key, Entry<Value>>();
  const kept = new Map<Key, Entry<Value>>();
  let total = 0;
  const remove = (key: Key): void => {
    const entry = entries.get(key);
    if (entry) {
      entries.delete(key);
      total -= entry.size;
    }
    kept.delete(key);
  };
  const add = (key: Key, entry: Entry<Value>): void => {
    entries.set(key, entry);
    total += entry.size;
  };
  const trim = (): void => {
    for (const [oldest, { size }] of entries) {
      if (total <= budget) break;
      entries.delete(oldest);
      total -= size;
    }
  };
  // Puts an entry among those `use` keeps.
  const keep = (key: Key, entry: Entry<Value>, use: number): void => {
    if (entries.delete(key)) total -= entry.size;
    entry.users = entry.users.filter((user) => user !== use && renders?.keeps(user));
    entry.users.push(use);
    kept.set(key, entry);
  };
  renders?.watch(() => {
    for (const [key, entry] of kept) {
      entry.users = entry.users.filter((user) => renders.keeps(user));
      if (entry.users.length > 0) continue;
      kept.delete(key);
      if (entry.size <= budget) add(key, entry);
    }
    trim();
  });
  return {
    get(key, use) {
      const entry = kept.get(key) ?? entries.get(key);
      if (!entry) return undefined;
      if (use !== undefined && renders?.keeps(use)) keep(key, entry, use);
      else if (entries.delete(key)) entries.set(key, entry);
      return entry.value;
    },
    set(key, value, use) {
      remove(key);
      const entry = { value, size: measure(key, value), users: [] };
      if (use !== undefined && renders?.keeps(use)) {
        keep(key, entry, use);
        return;
      }
      if (entry.size > budget) return;
      add(key, entry);
      trim();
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
