import { Parser } from "marked";
import type { MarkedOptions, Renderer, TextRenderer, Token, Tokens } from "marked";

import type { Citations } from "./footnotes";
import type { OutlineHeading } from "./outline";
import { RawElements } from "./raw-elements";

export type Writing = "html" | "slug" | "text";

export interface PreparedCode {
  painted: ReadonlyMap<Tokens.Code, string>;
  images: ReadonlyMap<Tokens.Code, string>;
  drawing: ReadonlySet<Tokens.Code>;
}

export class PageWriting {
  readonly use: number;
  readonly code: PreparedCode;
  readonly citations: Citations | undefined;
  readonly headings: OutlineHeading[] = [];
  readonly ids: Map<string, number>;
  readonly elements = new RawElements();
  codeBlocks = 0;
  typesetMath = 0;
  #writing: Writing = "html";

  constructor({ use, code, citations }: { use: number; code: PreparedCode; citations: Citations | undefined }) {
    this.use = use;
    this.code = code;
    this.citations = citations;
    this.ids = new Map((citations?.reservedIds() ?? []).map((id) => [id, 0]));
  }

  claimId(id: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.set(id, 0);
    return true;
  }

  get writing(): Writing {
    return this.#writing;
  }

  as<T>(mode: Writing, write: () => T): T {
    const outer = this.#writing;
    this.#writing = mode;
    try {
      return write();
    } finally {
      this.#writing = outer;
    }
  }
}

export class PageParser extends Parser {
  readonly page: PageWriting;

  constructor(options: MarkedOptions, page: PageWriting) {
    super(options);
    this.page = page;
  }

  override parse(tokens: Token[]): string {
    this.page.elements.balance.enter();
    const html = super.parse(tokens);
    this.page.elements.balance.exit();
    return html;
  }

  parseBlocks(groups: readonly Token[][]): { html: string; leavesOpen: boolean }[] {
    const written: { html: string; leavesOpen: boolean }[] = [];
    this.page.elements.balance.enter();
    for (const group of groups) {
      const html = super.parse(group);
      written.push({ html, leavesOpen: this.page.elements.balance.leavesOpen() });
    }
    this.page.elements.balance.exit();
    return written;
  }

  override parseInline(tokens: Token[], renderer?: Renderer | TextRenderer): string {
    if (renderer !== undefined && renderer !== this.renderer) return super.parseInline(tokens, renderer);
    this.page.elements.balance.enter();
    const html = super.parseInline(tokens);
    this.page.elements.balance.exit();
    return html;
  }
}

export function pageOf(parser: Parser): PageWriting {
  if (parser instanceof PageParser) return parser.page;
  throw new Error("written outside a page parse");
}
