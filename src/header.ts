import { escapeHtml } from "./html";
import { iconUse } from "./icons";
import { outlineAround } from "./outline";
import { MORE_ID, TABS_ID } from "./page-ids";

export interface DocumentTab {
  label: string;
  href: string;
}

export interface DocumentTabs {
  older: readonly DocumentTab[];
  current: string;
  newer: readonly DocumentTab[];
}

export function soleTab(label: string): DocumentTabs {
  return { older: [], current: label, newer: [] };
}

export function tabsHtml({ older, current, newer }: DocumentTabs): string {
  const link =
    (kind: string) =>
    ({ label, href }: DocumentTab): string =>
      `<li><a class="${kind}" href="${escapeHtml(href)}">${tabContent(label)}</a></li>`;
  const here = `<li><span class="tab" aria-current="page">${tabContent(current)}</span></li>`;
  return [...older.map(link("tab")), here, ...newer.map(link("tab ahead"))].join("");
}

function tabContent(label: string): string {
  return `${iconUse("file")}<span>${escapeHtml(label)}</span>`;
}

// The host moves the tabs that do not fit into the More menu once the page is laid out.
const MORE_HTML =
  `<div class="more"><span class="more-divider"></span>` +
  `<button class="more-toggle" popovertarget="${MORE_ID}"><span>More<span class="sr-only"> items</span></span>${iconUse("triangle-down")}</button>` +
  `<div id="${MORE_ID}" class="more-menu" popover><ul></ul></div></div>`;

export function headerHtml(tabs: DocumentTabs, outline: string): string {
  return (
    `<header class="page-header"><nav id="${TABS_ID}" class="tabs" aria-label="Documents"><ul>${tabsHtml(tabs)}</ul>${MORE_HTML}</nav>` +
    `${outlineAround(outline)}</header>`
  );
}
