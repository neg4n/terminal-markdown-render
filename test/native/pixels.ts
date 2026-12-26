import { expect } from 'vitest';

import type { Frame } from '../e2e/support/terminal.ts';

// What a test reads off a frame of a light page: where its links are and whether a colour shows.

export interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

type Rgb = (r: number, g: number, b: number) => boolean;

/** The blue of a link in a light terminal. */
export const BLUE: Rgb = (r, g, b) => b - r > 60 && b > g;
/** The red of a caution box, which a test document uses to mark the place a scroll has to reach. */
export const RED: Rgb = (r, g, b) => r - g > 80 && r - b > 80;

/** The boxes of a colour, one for each run of rows that holds it, from the top. */
export function boxes(frame: Frame, matches: Rgb): Box[] {
  const found: Box[] = [];
  let open: { left: number; right: number; top: number; bottom: number } | undefined;
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const [r, g, b] = frame.pixel(x, y);
      if (!matches(r, g, b)) continue;
      // A few rows without the colour, as between text and its underline, stay in one box.
      if (open && y - open.bottom > 8) {
        found.push(open);
        open = undefined;
      }
      open ??= { left: x, right: x, top: y, bottom: y };
      open.left = Math.min(open.left, x);
      open.right = Math.max(open.right, x);
      open.bottom = y;
    }
  }
  if (open) found.push(open);
  return found;
}

export function middle({ left, right, top, bottom }: Box): { x: number; y: number } {
  return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) };
}

/** The middle of the first link from the top. */
export function firstLink(frame: Frame): { x: number; y: number } {
  const [link] = boxes(frame, BLUE);
  expect(link, 'a link in the frame').toBeDefined();
  return middle(link!);
}

/** The box around what differs from the corner's colour within a region. */
export function inkBox(frame: Frame, region: Box): Box | undefined {
  const corner = frame.pixel(1, 1);
  const background = corner[0] + corner[1] + corner[2];
  return boxes(
    {
      ...frame,
      pixel: (x, y) =>
        x < region.left || x > region.right || y < region.top || y > region.bottom ? corner : frame.pixel(x, y),
    },
    (r, g, b) => Math.abs(r + g + b - background) > 90,
  )[0];
}
