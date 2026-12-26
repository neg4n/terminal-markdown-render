// The host part of a pane's URLs. Besides routing, it keeps panes apart where Chromium keys state by host, such as
// the page zoom pixel sets when a terminal moves to another display or the user presses ctrl and +.
export type PaneAuthority = string & { readonly __brand: "PaneAuthority" };

export function isPaneAuthority(value: string): value is PaneAuthority {
  return /^(local|p[1-9][0-9]*)$/.test(value);
}

export function authority(value: string): PaneAuthority {
  if (!isPaneAuthority(value)) throw new Error(`not a pane authority: ${value}`);
  return value;
}

export const LOCAL = authority("local");
