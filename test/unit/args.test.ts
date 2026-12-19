import { expect, it } from "vitest";

import { placement } from "../../src/args";

it.each([
  [{ split: "right", size: 40 }, true, { kind: "pane" }],
  [{ split: null, size: null }, false, { kind: "pane" }],
  [{ split: null, size: null }, true, { kind: "here" }],
  [{ split: null, size: 40 }, true, { kind: "invalid", reason: expect.stringContaining("--size needs --split") }],
] as const)("%j with a terminal on stdout: %s places the preview as %j", (args, onTerminal, expected) => {
  expect(placement(args as Parameters<typeof placement>[0], onTerminal)).toEqual(expected);
});
