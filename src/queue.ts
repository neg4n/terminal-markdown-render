interface QueueOptions<Input, Output> {
  run(input: Input): Promise<Output>;
  // The length of an input, compared with maxLength.
  lengthOf(input: Input): number;
  // Longer input is not passed on, and the call resolves with the fallback.
  maxLength: number;
  fallback: Output;
}

// Runs `run` one call at a time, in order, for a worker that can only do one thing at a time, such as a hidden
// window: a call starts once the one before it has settled. A rejection of `run` reaches its caller.
export function queueCalls<Input, Output>({
  run,
  lengthOf,
  maxLength,
  fallback,
}: QueueOptions<Input, Output>): (input: Input) => Promise<Output> {
  let last: Promise<unknown> = Promise.resolve();
  return (input) => {
    if (lengthOf(input) > maxLength) return Promise.resolve(fallback);
    const result = last.then(() => run(input));
    last = result.catch(() => {});
    return result;
  };
}

// The rejection of a call that took longer than its time limit.
export class TimedOut extends Error {
  override name = "TimedOut";
}

// The most characters of input a worker keeps as too slow to be sent again after its call timed out, as in the
// caches.
export const TOO_SLOW_BUDGET = 2_000_000;

// Splits items, in order, into runs whose lengths add up to at most maxLength. An item longer than that gets a run
// of its own.
export function splitByLength<Item>(
  items: readonly Item[],
  lengthOf: (item: Item) => number,
  maxLength: number,
): Item[][] {
  const runs: Item[][] = [];
  let run: Item[] = [];
  let length = 0;
  for (const item of items) {
    const itemLength = lengthOf(item);
    if (run.length > 0 && length + itemLength > maxLength) {
      runs.push(run);
      run = [];
      length = 0;
    }
    run.push(item);
    length += itemLength;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

// Runs `attempt`, and when it rejects with an error `retries` accepts calls `discard`, so the worker is replaced,
// and tries once more. A worker can fail for a passing reason, such as a lost GPU device; a second rejection, or
// one `retries` refuses, reaches the caller.
export async function retryOnce<Output>(
  attempt: () => Promise<Output>,
  discard: () => void,
  retries: (error: unknown) => boolean = () => true,
): Promise<Output> {
  try {
    return await attempt();
  } catch (error) {
    if (!retries(error)) throw error;
    discard();
    return attempt();
  }
}

// Runs `work`, and rejects with TimedOut when it takes longer than timeoutMs, after calling `onTimeout`, so the
// worker that is stuck can be thrown away; it rejects also when `onTimeout` throws. An answer that comes after that
// is dropped.
export function timeLimit<Output>(
  work: () => Promise<Output>,
  timeoutMs: number,
  onTimeout: () => void,
  what: string,
): Promise<Output> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        onTimeout();
      } finally {
        reject(new TimedOut(`${what} took over ${timeoutMs / 1000} seconds`));
      }
    }, timeoutMs);
    Promise.resolve().then(work).then(
      (output) => {
        clearTimeout(timer);
        resolve(output);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
