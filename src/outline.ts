import { escapeHtml } from "./html";
import { LIST_ICON } from "./octicons";

export interface OutlineHeading {
  depth: number;
  id: string;
  // The heading's plain text, unescaped.
  text: string;
}

// The ids the page gives its own elements start with this. It has a dot, which a heading slug never has, so no
// heading can take such an id, and the HTML filter drops it from raw HTML.
export const PAGE_ID_PREFIX = "tmr.";

const OUTLINE_ID = `${PAGE_ID_PREFIX}outline`;

// A button at the top right that opens a list of links to the headings, for a document with at least two headings.
// It uses the popover attribute, which opens and closes the list without a script. Each entry is indented by its
// depth below the shallowest heading.
export function outline(headings: readonly OutlineHeading[]): string {
  const entries = outlineEntries(headings);
  return entries === null ? "" : outlineAround(entries);
}

// The items of the outline's list, or null when the document gets no outline.
export function outlineEntries(headings: readonly OutlineHeading[]): string | null {
  if (headings.length < 2) return null;
  // Not Math.min(...depths): a document can have more headings than the engine takes arguments.
  const top = headings.reduce((shallowest, { depth }) => Math.min(shallowest, depth), 6);
  return headings
    .map(
      ({ depth, id, text }) =>
        `<li class="outline-level-${depth - top}"><a href="#${id}">${escapeHtml(text)}</a></li>`,
    )
    .join("");
}

export function outlineAround(entries: string): string {
  return (
    `<button class="outline-toggle" popovertarget="${OUTLINE_ID}" aria-label="Outline">${LIST_ICON}</button>` +
    `<nav id="${OUTLINE_ID}" class="outline" popover aria-label="Outline"><ul>${entries}</ul></nav>`
  );
}
