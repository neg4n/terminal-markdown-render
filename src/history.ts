export type Travel = { kind: "older" } | { kind: "newer" };

// goToIndex, never goBack or goForward: those skip entries Chromium marks skippable, such as a #fragment jump made
// without a user gesture.
export interface Entries {
  // Counts a traversal that is still loading, so a second step goes on from it.
  getActiveIndex(): number;
  length(): number;
  goToIndex(index: number): void;
}

export function entryFor(travel: Travel, active: number, length: number): number | null {
  const target = travel.kind === "older" ? active - 1 : active + 1;
  return target >= 0 && target < length && target !== active ? target : null;
}

export class History {
  readonly #entries: Entries;

  constructor(entries: Entries) {
    this.#entries = entries;
  }

  travel(travel: Travel): void {
    const target = entryFor(travel, this.#entries.getActiveIndex(), this.#entries.length());
    if (target !== null) this.#entries.goToIndex(target);
  }
}
