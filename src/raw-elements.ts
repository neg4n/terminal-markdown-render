import { NestingTooDeep } from "./nesting";

export const BLINK_MAX_TREE_DEPTH = 512;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const CLOSED_BY_SAME_NAME = new Set(["dd", "dt", "li", "option", "p", "rp", "rt", "tbody", "td", "tfoot", "th", "thead", "tr"]);

export class ElementDepth {
  readonly #open = new Map<string, number>();
  #depth = 0;

  get tooDeep(): boolean {
    return this.#depth > BLINK_MAX_TREE_DEPTH;
  }

  start(name: string): void {
    const count = this.#open.get(name) ?? 0;
    if (count > 0 && CLOSED_BY_SAME_NAME.has(name)) return;
    this.#depth += 1;
    this.#open.set(name, count + 1);
  }

  end(name: string): void {
    const count = this.#open.get(name) ?? 0;
    if (count === 0) return;
    this.#open.set(name, count - 1);
    this.#depth -= 1;
  }
}

export class ElementBalance {
  #balanced = true;
  #entered = 0;
  #scopes: string[][] | undefined;

  get balanced(): boolean {
    return this.#balanced;
  }

  leavesOpen(): boolean {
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
    this.#current()?.push(name);
  }

  end(name: string): void {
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

export class RawElements {
  readonly depth = new ElementDepth();
  readonly balance = new ElementBalance();

  start(name: string): void {
    if (VOID.has(name)) return;
    this.depth.start(name);
    this.balance.start(name);
    if (this.depth.tooDeep && this.balance.balanced) throw new NestingTooDeep();
  }

  end(name: string): void {
    this.depth.end(name);
    this.balance.end(name);
  }
}
