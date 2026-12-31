import type { EngineKeyEvent } from "@zenbu-labs/pixel";

import type { Travel } from "./history";

export type Command = { kind: "quit" } | { kind: "travel"; travel: Travel };

export interface Binding {
  key: string;
  modifier: "ctrl" | "alt" | null;
  command: Command;
}

const OLDER: Command = { kind: "travel", travel: { kind: "older" } };
const NEWER: Command = { kind: "travel", travel: { kind: "newer" } };

// ctrl+i is the i key with ctrl, which only a terminal with the Kitty keyboard protocol reports. Elsewhere it
// arrives as tab, which stays the page's own key. ctrl+[ is the same: elsewhere it arrives as escape. alt+left
// and alt+right are a browser's back and forward keys.
export const BINDINGS: readonly Binding[] = [
  { key: "q", modifier: null, command: { kind: "quit" } },
  { key: "c", modifier: "ctrl", command: { kind: "quit" } },
  { key: "o", modifier: "ctrl", command: OLDER },
  { key: "i", modifier: "ctrl", command: NEWER },
  { key: "left", modifier: "alt", command: OLDER },
  { key: "right", modifier: "alt", command: NEWER },
  { key: "[", modifier: "ctrl", command: OLDER },
  { key: "]", modifier: "ctrl", command: NEWER },
];

// While a text field has focus, a key without ctrl is typed into it, and alt+left moves its caret. ctrl+shift+c copies
// in terminals on Linux, and some pass it on, so it does not quit.
export function commandFor({ kind, key, mods }: EngineKeyEvent, typing: boolean): Command | null {
  if (kind === "release" || mods.super || (mods.ctrl && mods.alt) || (typing && !mods.ctrl)) return null;
  if (key === "c" && mods.shift) return null;
  const modifier = mods.ctrl ? "ctrl" : mods.alt ? "alt" : null;
  return BINDINGS.find((binding) => binding.key === key && binding.modifier === modifier)?.command ?? null;
}

export function keyName({ key, modifier }: Binding): string {
  return modifier === null ? key : `${modifier}+${key}`;
}
