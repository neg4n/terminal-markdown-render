export type ColorScheme = "dark" | "light";

// Dark when white text on the background has more contrast than black text, by WCAG's contrast ratio. The two
// ratios are equal at a relative luminance of about 0.18.
export function colorScheme([r, g, b]: readonly [number, number, number, ...number[]]): ColorScheme {
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const onWhite = 1.05 / (luminance + 0.05);
  const onBlack = (luminance + 0.05) / 0.05;
  return onWhite > onBlack ? "dark" : "light";
}

// An sRGB channel from 0 to 255 as linear light from 0 to 1.
function linear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
