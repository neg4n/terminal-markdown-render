// The page's colours from the terminal's: pixel's makeTheme (@zenbu-labs/pixel/dist/theme.js) written again, so the
// engine needs nothing of pixel, and pane.ts's pageColors over it.
import type { PageColors } from "../render";
import { colorScheme } from "../scheme";
import type { TerminalColors } from "./protocol";

export type Rgba = readonly [number, number, number, number];

// The colours as pixel reads them from a terminal: null for one the terminal did not report.
export interface ReportedColors {
  foreground: Rgba | null;
  background: Rgba | null;
  palette: readonly (Rgba | null | undefined)[];
}

export interface Theme {
  bg: Rgba;
  fg: Rgba;
  accent: Rgba;
  muted: Rgba;
  disabled: Rgba;
  field: Rgba;
  fieldBorder: Rgba;
  hover: Rgba;
  hoverStrong: Rgba;
  hairline: Rgba;
  selection: Rgba;
  red: Rgba;
  green: Rgba;
  yellow: Rgba;
  magenta: Rgba;
  cyan: Rgba;
}

export function mix(base: Rgba, toward: Rgba, t: number): Rgba {
  const channel = (from: number, to: number): number => Math.round(from + (to - from) * t);
  return [channel(base[0], toward[0]), channel(base[1], toward[1]), channel(base[2], toward[2]), 255];
}

export function makeTheme(colors: ReportedColors): Theme {
  const bg = colors.background ?? [30, 32, 38, 255];
  const fg = colors.foreground ?? [235, 237, 242, 255];
  const accent = colors.palette[12] ?? colors.palette[4] ?? [93, 156, 255, 255];
  return {
    bg,
    fg,
    accent,
    muted: mix(fg, bg, 0.35),
    disabled: mix(fg, bg, 0.7),
    field: mix(bg, fg, 0.06),
    fieldBorder: mix(bg, fg, 0.16),
    hover: mix(bg, fg, 0.12),
    hoverStrong: mix(bg, fg, 0.26),
    hairline: mix(bg, fg, 0.12),
    selection: mix(bg, accent, 0.35),
    red: colors.palette[9] ?? colors.palette[1] ?? [229, 72, 77, 255],
    green: colors.palette[10] ?? colors.palette[2] ?? [48, 164, 108, 255],
    yellow: colors.palette[11] ?? colors.palette[3] ?? [245, 165, 36, 255],
    magenta: colors.palette[13] ?? colors.palette[5] ?? [186, 148, 255, 255],
    cyan: colors.palette[14] ?? colors.palette[6] ?? [94, 201, 227, 255],
  };
}

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

// The runtime sends every colour as "#rrggbb" (protocol.ts).
export function parseHex(hex: string): Rgba {
  const match = HEX.exec(hex);
  if (!match) throw new Error(`not a #rrggbb colour: ${JSON.stringify(hex)}`);
  const [, r = "", g = "", b = ""] = match;
  return [parseInt(r, 16), parseInt(g, 16), parseInt(b, 16), 255];
}

// A colour the terminal did not report stays null, so makeTheme puts pixel's fallback in its place.
export function reported(terminal: TerminalColors): ReportedColors {
  const parse = (hex: string | null) => (hex === null ? null : parseHex(hex));
  return {
    foreground: parse(terminal.foreground),
    background: parse(terminal.background),
    palette: terminal.palette.map(parse),
  };
}

export function themeOf(terminal: TerminalColors): Theme {
  return makeTheme(reported(terminal));
}

export function pageColors(terminal: TerminalColors): PageColors {
  const theme = themeOf(terminal);
  return {
    scheme: colorScheme(theme.bg),
    bg: css(theme.bg),
    fg: css(theme.fg),
    muted: css(theme.muted),
    accent: css(theme.accent),
    hairline: css(theme.hairline),
    field: css(theme.field),
    red: css(theme.red),
    green: css(theme.green),
    yellow: css(theme.yellow),
    magenta: css(theme.magenta),
    cyan: css(theme.cyan),
  };
}

function css([r, g, b, a]: Rgba): string {
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

// A light terminal: GitHub's light theme. tmdr --dump-html renders with these, and so does
// scripts/dump-html-node.mjs, the check the dump is compared with.
export const DUMP_COLORS: TerminalColors = {
  foreground: "#1f2328",
  background: "#ffffff",
  palette: [
    "#24292f", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#6e7781",
    "#57606a", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#8c959f",
  ],
};
