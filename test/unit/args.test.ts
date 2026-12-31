import { expect, it } from "vitest";

import { placement, previewOptions } from "../../src/args";

it.each([
  [{ split: "right", size: 40 }, true, { kind: "pane" }],
  [{ split: null, size: null }, false, { kind: "pane" }],
  [{ split: null, size: null }, true, { kind: "here" }],
  [{ split: null, size: 40 }, true, { kind: "invalid", reason: expect.stringContaining("--size needs --split") }],
] as const)("%j with a terminal on stdout: %s places the preview as %j", (args, onTerminal, expected) => {
  expect(placement(args as Parameters<typeof placement>[0], onTerminal)).toEqual(expected);
});

// The native renderer answers the same: test/native/cli.test.ts.
it.each([
  [{ split: "sideways" }, "invalid --split sideways (right, left, down, up)"],
  [{ split: "right", size: "2" }, "invalid --size 2 (fraction between 0.2 and 0.95)"],
  [{ split: "sideways", size: "2" }, "invalid --split sideways (right, left, down, up)"],
  [{ split: "right", size: "0.5" }, "no such file: /no/such/notes.md"],
])("%j with a missing file is refused with: %s", (values, message) => {
  expect(() => previewOptions("/no/such/notes.md", values)).toThrow(new Error(message));
});
