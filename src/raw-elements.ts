import { NestingTooDeep } from "./nesting";

// Blink does not nest elements deeper than this.
export const MAX_RAW_DEPTH = 512;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

// A start tag of these closes an open element of the same name (a new <li> the open <li>), so a run of them written
// without end tags is one level deep.
const SIBLINGS = new Set(["dd", "dt", "li", "option", "p", "rp", "rt", "tbody", "td", "tfoot", "th", "thead", "tr"]);

// The raw HTML elements of one document as the filter lets them through.
//
// It tells whether they are simply balanced: a scope is everything one call of marked's parser writes (a paragraph's,
// heading's, cell's, emphasis's or link's content, or a list item's, a quote's or the document's blocks), and in
// every scope each end tag closes the element its scope opened last and every element is closed before the scope
// ends. Such a page is read by the browser as written; any other needs settling.
//
// It also counts how deep the elements nest, closing an element on the end tag of its name in any scope, and
// refuses a document that goes past MAX_RAW_DEPTH.
//
// Most documents have no raw HTML, so until the first tag a scope is only counted: every open scope has no element
// open then, and the lists of open elements are made at that tag.
export class RawElements {
  #balanced = true;
  // How many scopes are open.
  #entered = 0;
  // The elements each open scope has open, from the document's first tag on.
  #scopes: string[][] | undefined;
  readonly #open = new Map<string, number>();
  #depth = 0;
  #held = false;

  get balanced(): boolean {
    return this.#balanced;
  }

  // Whether, at a `boundary`, the scope in progress had an element open: one that holds what is written after it.
  get held(): boolean {
    return this.#held;
  }

  // Starts a new document.
  reset(): void {
    this.#balanced = true;
    this.#entered = 0;
    this.#scopes = undefined;
    this.#open.clear();
    this.#depth = 0;
    this.#held = false;
  }

  // Called between two top-level blocks.
  boundary(): void {
    if ((this.#scopes?.at(-1)?.length ?? 0) > 0) this.#held = true;
  }

  // Each call of marked's parser that writes the page is a scope: enter before it, exit after.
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

  // The elements the innermost scope has open, or undefined when no scope is open or the document is not balanced.
  #current(): string[] | undefined {
    if (!this.#balanced) return undefined;
    this.#scopes ??= Array.from({ length: this.#entered }, () => []);
    return this.#scopes.at(-1);
  }
}
