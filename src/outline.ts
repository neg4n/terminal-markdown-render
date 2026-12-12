import { escapeHtml } from "./html";
import { LIST_ICON } from "./octicons";

export interface OutlineHeading {
  depth: number;
  id: string;
  text: string;
}

export const PAGE_ID_PREFIX = "tmr.";

const OUTLINE_ID = `${PAGE_ID_PREFIX}outline`;

export function outline(headings: readonly OutlineHeading[]): string {
  const entries = outlineEntries(headings);
  return entries === null ? "" : outlineAround(entries);
}

export function outlineEntries(headings: readonly OutlineHeading[]): string | null {
  if (headings.length < 2) return null;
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
