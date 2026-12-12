import type { RenderCache } from "./lru";
import { paint } from "./paint";
import type { Late } from "./render";

export interface Span {
  type: string;
  start: number;
  end: number;
}

export type HighlightInput = string;

export type Lexed = readonly Span[] | null;

export type Highlight = (codes: readonly HighlightInput[], signal?: AbortSignal) => Promise<readonly Lexed[]>;

type Colouring = { kind: "painted"; html: string; cached: boolean } | { kind: "failed" } | { kind: "unsent" };

export interface Asked {
  painted: ReadonlyMap<HighlightInput, string>;
  done: Promise<Late>;
}

export class CodeColours {
  readonly #highlight: Highlight;
  readonly #cache: RenderCache<HighlightInput, string>;
  readonly #inFlight = new Map<HighlightInput, Promise<Colouring>>();

  constructor(highlight: Highlight, cache: RenderCache<HighlightInput, string>) {
    this.#highlight = highlight;
    this.#cache = cache;
  }

  kept(code: HighlightInput, use: number): string | undefined {
    return this.#cache.get(code, use);
  }

  paint(codes: readonly HighlightInput[], run: { use: number; signal: AbortSignal | undefined }): Asked {
    const painted = new Map<HighlightInput, string>();
    return { painted, done: this.#paintInto(painted, codes, run) };
  }

  async #paintInto(
    painted: Map<HighlightInput, string>,
    codes: readonly HighlightInput[],
    { use, signal }: { use: number; signal: AbortSignal | undefined },
  ): Promise<Late> {
    let cached = false;
    let wanted = codes;
    while (wanted.length > 0 && !signal?.aborted) {
      const waits = new Map<HighlightInput, Promise<Colouring>>();
      const fresh: HighlightInput[] = [];
      for (const code of wanted) {
        const shared = this.#inFlight.get(code);
        if (shared) waits.set(code, shared);
        else fresh.push(code);
      }
      if (fresh.length > 0) {
        const call = this.#highlight(fresh, signal).catch(() => null);
        fresh.forEach((code, index) => {
          const result: Promise<Colouring> = call.then((answered) => {
            if (this.#inFlight.get(code) === result) this.#inFlight.delete(code);
            return this.#settle(code, readLexed(answered, index), signal, use);
          });
          this.#inFlight.set(code, result);
          waits.set(code, result);
        });
      }
      const unsent: HighlightInput[] = [];
      for (const [code, result] of waits) {
        const colouring = await result;
        if (colouring.kind === "painted") {
          painted.set(code, colouring.html);
          cached ||= colouring.cached;
          this.#cache.get(code, use);
        } else if (colouring.kind === "unsent") unsent.push(code);
      }
      wanted = unsent;
    }
    return { cached };
  }

  #settle(code: HighlightInput, lexed: Lexed | "invalid", signal: AbortSignal | undefined, use: number): Colouring {
    if (lexed === "invalid") return { kind: "failed" };
    const spans = lexed ?? [];
    if (spans.length === 0 && signal?.aborted) return { kind: "unsent" };
    const html = paint(code, spans);
    const cached = spans.length > 0;
    if (cached) this.#cache.set(code, html, use);
    return { kind: "painted", html, cached };
  }
}

function readLexed(answered: unknown, index: number): Lexed | "invalid" {
  try {
    return lexedAt(answered, index);
  } catch {
    return "invalid";
  }
}

function lexedAt(answered: unknown, index: number): Lexed | "invalid" {
  if (!Array.isArray(answered)) return "invalid";
  const entry: unknown = answered[index];
  if (entry === null) return null;
  if (!Array.isArray(entry)) return "invalid";
  const items: readonly unknown[] = entry;
  const spans: Span[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) return "invalid";
    if (!("type" in item && "start" in item && "end" in item)) return "invalid";
    const { type, start, end } = item;
    if (typeof type !== "string" || typeof start !== "number" || typeof end !== "number") return "invalid";
    spans.push({ type, start, end });
  }
  return spans;
}
