/*
 * flru 1.0.2, https://github.com/lukeed/flru
 * Adapted to TypeScript: generic over the value type, with a Map for each generation.
 *
 * MIT License
 *
 * Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

export interface Flru<V> {
  clear(): void;
  has(key: string): boolean;
  get(key: string): V | undefined;
  set(key: string, value: V): void;
}

export function flru<V extends {} | null>(max: number): Flru<V> {
  const limit = max || 1;
  let num = 0;
  let curr = new Map<string, V>();
  let prev = new Map<string, V>();

  function keep(key: string, value: V): void {
    if (++num > limit) {
      prev = curr;
      reset(true);
      ++num;
    }
    curr.set(key, value);
  }

  function reset(isPartial: boolean): void {
    num = 0;
    curr = new Map();
    if (!isPartial) prev = new Map();
  }

  return {
    clear: () => reset(false),
    has: (key) => curr.has(key) || prev.has(key),
    get(key) {
      const current = curr.get(key);
      if (current !== undefined) return current;
      const previous = prev.get(key);
      if (previous !== undefined) keep(key, previous);
      return previous;
    },
    set(key, value) {
      if (curr.has(key)) curr.set(key, value);
      else keep(key, value);
    },
  };
}
