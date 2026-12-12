import type { Lru } from "./lru";
import { paint } from "./paint";

export interface Span {
  type: string;
  start: number;
  end: number;
}

export type Highlight = (codes: readonly string[], signal?: AbortSignal) => Promise<readonly (readonly Span[])[]>;

export type Highlighting =
  | { kind: "painted"; html: string; cached: boolean }
  | { kind: "failed" }
  | { kind: "unsent" };

export interface CodePainters {
  highlight: Highlight;
  painted: Lru<string, string>;
  inFlight: Map<string, Promise<Highlighting>>;
  use: number;
}

export async function highlightCodes(
  codes: string[],
  { highlight, painted, inFlight, use }: CodePainters,
  signal: AbortSignal | undefined,
  html: Map<string, string>,
): Promise<boolean> {
  let cached = false;
  let wanted = codes;
  while (wanted.length > 0 && !signal?.aborted) {
    const waits = new Map<string, Promise<Highlighting>>();
    const fresh: string[] = [];
    for (const code of wanted) {
      const shared = inFlight.get(code);
      if (shared) waits.set(code, shared);
      else fresh.push(code);
    }
    if (fresh.length > 0) {
      const call = highlight(fresh, signal).catch(() => null);
      fresh.forEach((code, index) => {
        const result: Promise<Highlighting> = call.then((lists) => {
          if (inFlight.get(code) === result) inFlight.delete(code);
          return settleHighlighting(code, spansAt(lists, index), signal, painted, use);
        });
        inFlight.set(code, result);
        waits.set(code, result);
      });
    }
    const unsent: string[] = [];
    for (const [code, result] of waits) {
      const highlighting = await result;
      if (highlighting.kind === "painted") {
        html.set(code, highlighting.html);
        cached ||= highlighting.cached;
        painted.get(code, use);
      } else if (highlighting.kind === "unsent") unsent.push(code);
    }
    wanted = unsent;
  }
  return cached;
}

function spansAt(lists: unknown, index: number): Span[] | undefined {
  try {
    if (!Array.isArray(lists)) return undefined;
    const list: unknown = lists[index];
    if (!Array.isArray(list)) return undefined;
    const items: readonly unknown[] = list;
    const spans: Span[] = [];
    for (const item of items) {
      if (typeof item !== "object" || item === null || !("type" in item && "start" in item && "end" in item)) {
        return undefined;
      }
      const { type, start, end } = item;
      if (typeof type !== "string" || typeof start !== "number" || typeof end !== "number") return undefined;
      spans.push({ type, start, end });
    }
    return spans;
  } catch {
    return undefined;
  }
}

function settleHighlighting(
  code: string,
  spans: readonly Span[] | undefined,
  signal: AbortSignal | undefined,
  painted: Lru<string, string>,
  use: number,
): Highlighting {
  if (spans === undefined) return { kind: "failed" };
  if (spans.length === 0 && signal?.aborted) return { kind: "unsent" };
  const html = paint(code, spans);
  const cached = spans.length > 0;
  if (cached) painted.set(code, html, use);
  return { kind: "painted", html, cached };
}
