export interface QueueLimits {
  // Longer input is not passed on, and the call resolves with the fallback.
  maxLength: number;
  // A call that takes longer resolves with the fallback.
  timeoutMs: number;
}

interface QueueOptions<Input, Output> {
  run(input: Input): Promise<Output>;
  // The length of an input, compared with maxLength.
  lengthOf(input: Input): number;
  // Called when a call times out, so the next call gets a worker that is not stuck.
  onTimeout(): void;
  fallback: Output;
  limits: QueueLimits;
}

// Runs `run` one call at a time, in order, for a worker that can only do one thing at a time, such as a hidden
// window. A rejection of `run` reaches its caller; an answer that comes after the timeout is dropped.
export function queueCalls<Input, Output>({
  run,
  lengthOf,
  onTimeout,
  fallback,
  limits,
}: QueueOptions<Input, Output>): (input: Input) => Promise<Output> {
  let last: Promise<unknown> = Promise.resolve();
  return (input) => {
    if (lengthOf(input) > limits.maxLength) return Promise.resolve(fallback);
    const result = last.then(() => withTimeout(() => run(input), onTimeout, fallback, limits.timeoutMs));
    last = result.catch(() => {});
    return result;
  };
}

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

// Runs `attempt`, and when it rejects calls `discard`, so the worker is replaced, and tries once more. A worker can
// fail for a passing reason, such as a lost GPU device; a second rejection reaches the caller.
export async function retryOnce<Output>(attempt: () => Promise<Output>, discard: () => void): Promise<Output> {
  try {
    return await attempt();
  } catch {
    discard();
    return attempt();
  }
}

function withTimeout<Output>(
  run: () => Promise<Output>,
  onTimeout: () => void,
  fallback: Output,
  timeoutMs: number,
): Promise<Output> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve(fallback);
    }, timeoutMs);
    Promise.resolve().then(run).then(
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
