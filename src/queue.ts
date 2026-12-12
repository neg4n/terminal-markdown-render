interface QueueOptions<Input, Output> {
  run(input: Input): Promise<Output>;
  lengthOf(input: Input): number;
  maxLength: number;
  fallback: Output;
}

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

export class TimedOut extends Error {
  override name = "TimedOut";
}

export const TOO_SLOW_BUDGET = 2_000_000;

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
