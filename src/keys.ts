import type { EngineKeyEvent } from "@zenbu-labs/pixel";

import type { Travel } from "./history";

export type Command = { kind: "quit" } | { kind: "travel"; travel: Travel };

export interface Binding {
  key: string;
  ctrl: boolean;
  command: Command;
}

// ctrl+i is the i key with ctrl, which only a terminal with the Kitty keyboard protocol reports. Elsewhere it
// arrives as tab, which stays the page's own key.
export const BINDINGS: readonly Binding[] = [
  { key: "q", ctrl: false, command: { kind: "quit" } },
  { key: "c", ctrl: true, command: { kind: "quit" } },
  { key: "o", ctrl: true, command: { kind: "travel", travel: { kind: "older" } } },
  { key: "i", ctrl: true, command: { kind: "travel", travel: { kind: "newer" } } },
];

// While a text field has focus, a key without ctrl is typed into it.
export function commandFor({ kind, key, mods }: EngineKeyEvent, typing: boolean): Command | null {
  if (kind === "release" || mods.alt || mods.super || (typing && !mods.ctrl)) return null;
  return BINDINGS.find((binding) => binding.key === key && binding.ctrl === mods.ctrl)?.command ?? null;
}

export function keyName({ key, ctrl }: Binding): string {
  return ctrl ? `ctrl+${key}` : key;
}
