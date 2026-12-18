import { CHECK_PATHS, COPY_PATHS, FILE_PATHS, FILTER_PATHS, LINK_PATHS, TRIANGLE_DOWN_PATHS } from "./octicons";
import { pageId } from "./page-ids";

export type Icon = "link" | "copy" | "check" | "file" | "triangle-down" | "filter";

const ICON_PATHS: ReadonlyMap<Icon, string> = new Map([
  ["link", LINK_PATHS],
  ["copy", COPY_PATHS],
  ["check", CHECK_PATHS],
  ["file", FILE_PATHS],
  ["triangle-down", TRIANGLE_DOWN_PATHS],
  ["filter", FILTER_PATHS],
]);

function iconId(icon: Icon): string {
  return pageId(`icon-${icon}`);
}

export function iconUse(icon: Icon): string {
  return `<svg aria-hidden="true" width="16" height="16"><use href="#${iconId(icon)}"/></svg>`;
}

const SYMBOLS = [...ICON_PATHS]
  .map(([icon, paths]) => `<symbol id="${iconId(icon)}" viewBox="0 0 16 16">${paths}</symbol>`)
  .join("");
export const ICON_SPRITE = `<svg aria-hidden="true" width="0" height="0" style="position: absolute">${SYMBOLS}</svg>`;
