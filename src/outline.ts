import { escapeHtml } from "./html";
import { iconUse } from "./icons";
import { LIST_ICON } from "./octicons";
import { OUTLINE_FILTER_ID, OUTLINE_ID } from "./page-ids";

export interface OutlineHeading {
  depth: number;
  id: string;
  text: string;
}

export function outlineEntries(headings: readonly OutlineHeading[]): string {
  return headings
    .map(({ depth, id, text }) => `<li class="outline-level-${depth}"><a href="#${id}">${escapeHtml(text)}</a></li>`)
    .join("");
}

export function outlineAround(entries: string): string {
  return (
    `<button class="outline-toggle" popovertarget="${OUTLINE_ID}" aria-label="Outline">${LIST_ICON}</button>` +
    `<nav id="${OUTLINE_ID}" class="outline" popover aria-label="Outline">` +
    `<label class="outline-filter">${iconUse("filter")}` +
    `<input id="${OUTLINE_FILTER_ID}" type="text" placeholder="Filter headings" aria-label="Filter headings" autocomplete="off" autofocus></label>` +
    `<ul>${entries}</ul></nav>`
  );
}
