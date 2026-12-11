import { CHECK_PATHS, COPY_PATHS, LINK_PATHS } from "./octicons";
import { PAGE_ID_PREFIX } from "./outline";

export type Icon = "link" | "copy" | "check";

// In the order the sprite defines them.
const ICON_PATHS: ReadonlyMap<Icon, string> = new Map([
  ["link", LINK_PATHS],
  ["copy", COPY_PATHS],
  ["check", CHECK_PATHS],
]);

function iconId(icon: Icon): string {
  return `${PAGE_ID_PREFIX}icon-${icon}`;
}

// A 16 pixel icon drawn from the page's sprite. It is decorative: the link or button around it carries the label.
// It takes its colour from `fill`, which the symbol's paths inherit through `use`.
export function iconUse(icon: Icon): string {
  return `<svg aria-hidden="true" width="16" height="16"><use href="#${iconId(icon)}"/></svg>`;
}

// One hidden SVG that defines each icon in `icons` once, or nothing when there are none. It takes no space, and it
// goes before <main> so that <main> keeps only the document.
export function iconSprite(icons: ReadonlySet<Icon>): string {
  const symbols = [...ICON_PATHS]
    .filter(([icon]) => icons.has(icon))
    .map(([icon, paths]) => `<symbol id="${iconId(icon)}" viewBox="0 0 16 16">${paths}</symbol>`)
    .join("");
  if (symbols === "") return "";
  return `<svg aria-hidden="true" width="0" height="0" style="position: absolute">${symbols}</svg>`;
}
