export interface Lru<Key, Value> {
  get(key: Key): Value | undefined;
  set(key: Key, value: Value): void;
  delete(key: Key): boolean;
}

interface LruOptions<Key, Value> {
  budget: number;
  measure(key: Key, value: Value): number;
}

export function textLength(key: string, value: string): number {
  return key.length + value.length;
}

export function createLru<Key, Value>({ budget, measure }: LruOptions<Key, Value>): Lru<Key, Value> {
  const entries = new Map<Key, { value: Value; size: number }>();
  let total = 0;
  const remove = (key: Key): boolean => {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    total -= entry.size;
    return true;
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
      for (const [oldest, entry] of entries) {
        if (total <= budget) break;
        entries.delete(oldest);
        total -= entry.size;
      }
    },
    delete: remove,
  };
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

export interface RenderCache<Key, Value> {
  get(key: Key, use: number): Value | undefined;
  set(key: Key, value: Value, use: number): void;
}

interface Pinnable<Value> {
  value: Value;
  size: number;
  users: number[];
}

export function createRenderCache<Key, Value>({
  budget,
  measure,
  renders,
}: LruOptions<Key, Value> & { renders: Renders }): RenderCache<Key, Value> {
  const unpinned = createLru<Key, Pinnable<Value>>({ budget, measure: (_key, { size }) => size });
  const pinned = new Map<Key, Pinnable<Value>>();
  const pin = (key: Key, entry: Pinnable<Value>, use: number): void => {
    unpinned.delete(key);
    entry.users = entry.users.filter((user) => user !== use && renders.keeps(user));
    entry.users.push(use);
    pinned.set(key, entry);
  };
  renders.watch(() => {
    for (const [key, entry] of pinned) {
      entry.users = entry.users.filter((user) => renders.keeps(user));
      if (entry.users.length > 0) continue;
      pinned.delete(key);
      unpinned.set(key, entry);
    }
  });
  return {
    get(key, use) {
      const entry = pinned.get(key) ?? unpinned.get(key);
      if (!entry) return undefined;
      if (renders.keeps(use)) pin(key, entry, use);
      return entry.value;
    },
    set(key, value, use) {
      unpinned.delete(key);
      pinned.delete(key);
      const entry = { value, size: measure(key, value), users: [] };
      if (renders.keeps(use)) pin(key, entry, use);
      else unpinned.set(key, entry);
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
