import { createRequire } from "node:module";
import path from "node:path";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { DUMP_COLORS, makeTheme, pageColors, parseHex, themeOf } from "../../src/engine/theme";
import type { ReportedColors, Rgba } from "../../src/engine/theme";
import { colorScheme } from "../../src/scheme";

// pixel's own makeTheme, the one the Electron app uses, read from its file: the package exports only its index.
const require = createRequire(import.meta.url);
const pixelTheme: { makeTheme(colors: ReportedColors): Record<string, Rgba> } = require(
  path.join(path.dirname(require.resolve("@zenbu-labs/pixel/package.json")), "dist", "theme.js"),
);

const channel = fc.integer({ min: 0, max: 255 });
const rgba: fc.Arbitrary<Rgba> = fc.tuple(channel, channel, channel, channel);
const reported: fc.Arbitrary<ReportedColors> = fc.record({
  foreground: fc.option(rgba),
  background: fc.option(rgba),
  palette: fc.array(fc.option(rgba), { maxLength: 16 }),
});

describe("theme.ts", () => {
  it("makes the theme pixel's makeTheme makes, reported colours or not", () => {
    fc.assert(
      fc.property(reported, (colors) => {
        expect(makeTheme(colors)).toEqual(pixelTheme.makeTheme(colors));
      }),
      { numRuns: 2000 },
    );
  });

  it("gives the page the theme's colours as CSS, and the scheme of its background", () => {
    const theme = pixelTheme.makeTheme({
      foreground: [31, 35, 40, 255],
      background: [255, 255, 255, 255],
      palette: DUMP_COLORS.palette.map(parseHex),
    });
    const css = ([r, g, b, a]: Rgba): string => `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
    expect(pageColors(DUMP_COLORS)).toEqual({
      scheme: colorScheme(theme.bg ?? [0, 0, 0, 0]),
      bg: "rgba(255, 255, 255, 1.000)",
      fg: "rgba(31, 35, 40, 1.000)",
      muted: css(theme.muted ?? [0, 0, 0, 0]),
      accent: "rgba(33, 139, 255, 1.000)",
      hairline: css(theme.hairline ?? [0, 0, 0, 0]),
      field: css(theme.field ?? [0, 0, 0, 0]),
      red: "rgba(164, 14, 38, 1.000)",
      green: "rgba(26, 127, 55, 1.000)",
      yellow: "rgba(99, 60, 1, 1.000)",
      magenta: "rgba(164, 117, 249, 1.000)",
      cyan: "rgba(49, 146, 170, 1.000)",
    });
    expect(pageColors(DUMP_COLORS).scheme).toBe("light");
  });

  it("gives colours the terminal did not report pixel's fallbacks: a dark page when it reports none", () => {
    const none = { foreground: null, background: null, palette: Array<string | null>(16).fill(null) };
    const theme = pixelTheme.makeTheme({ foreground: null, background: null, palette: none.palette.map(() => null) });
    expect(themeOf(none)).toEqual(theme);
    expect(pageColors(none)).toMatchObject({ scheme: "dark", bg: "rgba(30, 32, 38, 1.000)", fg: "rgba(235, 237, 242, 1.000)", accent: "rgba(93, 156, 255, 1.000)" });
    // One reported colour is kept; the accent falls back from index 12 to index 4.
    const some = { ...none, palette: none.palette.map((_, i) => (i === 4 ? "#0000ee" : null)) };
    expect(themeOf(some)).toEqual(pixelTheme.makeTheme({ foreground: null, background: null, palette: some.palette.map((hex) => (hex ? parseHex(hex) : null)) }));
    expect(themeOf(some).accent).toEqual([0, 0, 238, 255]);
  });

  it("reads #rrggbb in either case, and refuses anything else", () => {
    expect(parseHex("#0969DA")).toEqual([9, 105, 218, 255]);
    for (const bad of ["0969da", "#0969d", "#0969dag", "rgb(1,2,3)", ""]) expect(() => parseHex(bad)).toThrow();
  });
});
