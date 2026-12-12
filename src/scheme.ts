export type ColorScheme = "dark" | "light";

type Rgb = readonly [number, number, number, ...number[]];

const WHITE = 1;
const BLACK = 0;

export function colorScheme(background: Rgb): ColorScheme {
  const luminance = relativeLuminance(background);
  return contrast(WHITE, luminance) > contrast(luminance, BLACK) ? "dark" : "light";
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(lighter: number, darker: number): number {
  return (lighter + 0.05) / (darker + 0.05);
}

function linear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
