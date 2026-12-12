export interface Lru<Key, Value> {
  get(key: Key, use?: number): Value | undefined;
  set(key: Key, value: Value, use?: number): void;
}

interface LruOptions<Key, Value> {
  budget: number;
  measure(key: Key, value: Value): number;
  renders?: Renders;
}

export function textLength(key: string, value: string): number {
  return key.length + value.length;
}

export class Renders {
  #next = 0;
  readonly #active = new Set<number>();
  #latest: number | undefined;
  readonly #caches = new Set<() => void>();

  begin(): number {
    this.#next += 1;
    this.#active.add(this.#next);
    return this.#next;
  }

  end(id: number, finished: boolean): void {
    if (!this.#active.delete(id)) return;
    if (finished) this.#latest = id;
    for (const release of this.#caches) release();
  }

  keeps(id: number): boolean {
    return this.#active.has(id) || id === this.#latest;
  }

  watch(release: () => void): void {
    this.#caches.add(release);
  }
}

interface Entry<Value> {
  value: Value;
  size: number;
  users: number[];
}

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

export function createTextSet(budget: number): TextSet {
  const texts = createLru<string, true>({ budget, measure: (text) => text.length });
  return {
    has: (text) => texts.get(text) !== undefined,
    add: (text) => texts.set(text, true),
  };
}
