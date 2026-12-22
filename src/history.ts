import { tabsHtml } from "./header";
import { historyHref } from "./page-links";
import { trailOf } from "./trail";
import type { Stop } from "./trail";

export type Travel = { kind: "older" } | { kind: "newer" } | { kind: "entry"; index: number };

// goToIndex, never goBack or goForward: those skip entries Chromium marks skippable, such as a #fragment jump made
// without a user gesture.
export interface Entries {
  // Counts a traversal that is still loading, so a second step goes on from it.
  getActiveIndex(): number;
  length(): number;
  getAllEntries(): readonly { url: string }[];
  goToIndex(index: number): void;
}

export interface TabRow {
  showTabs(html: string): void;
}

// A second goToIndex to the entry already loading starts its load again, so the active entry is never a target.
export function entryFor(travel: Travel, active: number, length: number): number | null {
  const target = travel.kind === "entry" ? travel.index : travel.kind === "older" ? active - 1 : active + 1;
  return Number.isInteger(target) && target >= 0 && target < length && target !== active ? target : null;
}

export class History {
  readonly #entries: Entries;
  readonly #tabs: TabRow;

  constructor(entries: Entries, tabs: TabRow) {
    this.#entries = entries;
    this.#tabs = tabs;
  }

  travel(travel: Travel): void {
    const target = entryFor(travel, this.#entries.getActiveIndex(), this.#entries.length());
    if (target !== null) this.#entries.goToIndex(target);
  }

  urls(): string[] {
    return this.#entries.getAllEntries().map(({ url }) => url);
  }

  paint(): void {
    const urls = this.urls();
    const trail = trailOf(urls, this.#entries.getActiveIndex());
    if (trail === null) return;
    const link = ({ label, entry }: Stop) => ({ label, href: historyHref(entry) });
    this.#tabs.showTabs(tabsHtml({ older: trail.older.map(link), current: trail.current, newer: trail.newer.map(link) }));
  }
}
