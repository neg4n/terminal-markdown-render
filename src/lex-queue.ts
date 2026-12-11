import type { Highlight, Span } from "./render";

export interface LexLimits {
  // Longer code is not lexed and renders as plain code.
  maxLength: number;
  // A call that takes longer resolves with no spans.
  timeoutMs: number;
}

export const LEX_LIMITS: LexLimits = { maxLength: 100_000, timeoutMs: 10_000 };

interface LexQueueOptions {
  lex(code: string): Promise<readonly Span[]>;
  // Called when a call times out, so the next call gets a lexer that is not stuck.
  onTimeout(): void;
  limits?: LexLimits;
}

// Runs lex one call at a time, in order. A rejection of lex reaches its caller; an answer that comes after the
// timeout is dropped.
export function queueLexer({ lex, onTimeout, limits = LEX_LIMITS }: LexQueueOptions): Highlight {
  let last: Promise<unknown> = Promise.resolve();
  return (code) => {
    if (code.length > limits.maxLength) return Promise.resolve([]);
    const result = last.then(() => withTimeout(() => lex(code), onTimeout, limits.timeoutMs));
    last = result.catch(() => {});
    return result;
  };
}

function withTimeout(
  run: () => Promise<readonly Span[]>,
  onTimeout: () => void,
  timeoutMs: number,
): Promise<readonly Span[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve([]);
    }, timeoutMs);
    Promise.resolve().then(run).then(
      (spans) => {
        clearTimeout(timer);
        resolve(spans);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
