import { escapeHtml } from "./html";
import { iconUse } from "./icons";
import { outlineAround } from "./outline";
import { TABS_ID } from "./page-ids";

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
  const link = ({ label, href }: DocumentTab): string =>
    `<li><a class="tab" href="${escapeHtml(href)}">${tabContent(label)}</a></li>`;
  const here = `<li><span class="tab" aria-current="page">${tabContent(current)}</span></li>`;
  return [...older.map(link), here, ...newer.map(link)].join("");
}

function tabContent(label: string): string {
  return `${iconUse("file")}<span>${escapeHtml(label)}</span>`;
}

export function headerHtml(tabs: DocumentTabs, outline: string): string {
  return (
    `<header class="box-header"><nav id="${TABS_ID}" class="tabs" aria-label="Documents"><ul>${tabsHtml(tabs)}</ul></nav>` +
    `${outlineAround(outline)}</header>`
  );
}
