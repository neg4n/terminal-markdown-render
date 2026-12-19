import { expect, it } from "vitest";

import { colorScheme } from "../../src/scheme";

it.each([
  [[0, 0, 0], "dark"],
  [[30, 30, 46], "dark"],
  [[255, 255, 255], "light"],
  [[253, 246, 227], "light"],
  // A mid grey goes by luminance: green weighs far more than blue.
  [[0, 200, 0], "light"],
  [[0, 0, 255], "dark"],
] as const)("a background of %j is the %s scheme", (background, scheme) => {
  expect(colorScheme(background)).toBe(scheme);
});
