import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { queueCalls, TimedOut, timeLimit } from "../../src/queue";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("gives up on work that takes too long, and says so", async () => {
  const onTimeout = vi.fn();
  const limited = timeLimit(() => new Promise<never>(() => {}), 2000, onTimeout, "highlighting");
  const outcome = expect(limited).rejects.toThrow(new TimedOut("highlighting took over 2 seconds"));
  await vi.advanceTimersByTimeAsync(1999);
  expect(onTimeout).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await outcome;
  expect(onTimeout).toHaveBeenCalledOnce();
});

it("returns work that finishes in time", async () => {
  const onTimeout = vi.fn();
  await expect(timeLimit(async () => "done", 2000, onTimeout, "x")).resolves.toBe("done");
  await vi.advanceTimersByTimeAsync(5000);
  expect(onTimeout).not.toHaveBeenCalled();
});

it("runs queued calls one at a time, in order, and answers oversized input with the fallback at once", async () => {
  const running: string[] = [];
  const run = vi.fn(async (input: string) => {
    running.push(input);
    expect(running).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    running.pop();
    return input.toUpperCase();
  });
  const call = queueCalls({ run, lengthOf: (input) => input.length, maxLength: 3, fallback: "too long" });
  const answers = Promise.all([call("a"), call("b"), call("long")]);
  await vi.advanceTimersByTimeAsync(20);
  expect(await answers).toEqual(["A", "B", "too long"]);
  expect(run.mock.calls.map(([input]) => input)).toEqual(["a", "b"]);
});
