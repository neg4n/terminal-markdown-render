import { NestingTooDeep } from "./nesting";

export const MAX_RAW_DEPTH = 512;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const SIBLINGS = new Set(["dd", "dt", "li", "option", "p", "rp", "rt", "tbody", "td", "tfoot", "th", "thead", "tr"]);

export class RawElements {
  #balanced = true;
  #entered = 0;
  #scopes: string[][] | undefined;
  readonly #open = new Map<string, number>();
  #depth = 0;

  get balanced(): boolean {
    return this.#balanced;
  }

  reset(): void {
    this.#balanced = true;
    this.#entered = 0;
    this.#scopes = undefined;
    this.#open.clear();
    this.#depth = 0;
  }

  holds(): boolean {
    return (this.#scopes?.at(-1)?.length ?? 0) > 0;
  }

  enter(): void {
    this.#entered += 1;
    this.#scopes?.push([]);
  }

  exit(): void {
    this.#entered -= 1;
    const open = this.#scopes?.pop();
    if (open !== undefined && open.length > 0) this.#balanced = false;
  }

  start(name: string): void {
    if (VOID.has(name)) return;
    const count = this.#open.get(name) ?? 0;
    if (count === 0 || !SIBLINGS.has(name)) {
      this.#depth += 1;
      if (this.#depth > MAX_RAW_DEPTH) throw new NestingTooDeep();
      this.#open.set(name, count + 1);
    }
    this.#current()?.push(name);
  }

  end(name: string): void {
    const count = this.#open.get(name) ?? 0;
    if (count > 0) {
      this.#open.set(name, count - 1);
      this.#depth -= 1;
    }
    const open = this.#current();
    if (open === undefined) return;
    if (open.at(-1) === name) open.pop();
    else this.#balanced = false;
  }

  #current(): string[] | undefined {
    if (!this.#balanced) return undefined;
    this.#scopes ??= Array.from({ length: this.#entered }, () => []);
    return this.#scopes.at(-1);
  }
}
