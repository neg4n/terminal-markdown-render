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
