import type { EngineKeyEvent } from "@zenbu-labs/pixel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { chordTable } from "../../src/engine/chords";
import type { Chord } from "../../src/engine/protocol";
import { BINDINGS, commandFor } from "../../src/keys";
import type { Command } from "../../src/keys";

const TABLE = chordTable(BINDINGS, commandFor);

// What the runtime does with the table (packages/tmdr-native/keys.blood): a lookup, no policy. super has no place in a chord.
function verdict(table: readonly Chord[], { key, kind, mods }: EngineKeyEvent, typing: boolean): Chord["command"] | null {
  if (kind === "release" || mods.super) return null;
  const chord = table.find(
    (each) => each.key === key && each.ctrl === mods.ctrl && each.alt === mods.alt && each.shift === mods.shift,
  );
  return chord && (!typing || chord.whileTyping) ? chord.command : null;
}

function named(command: Command | null): Chord["command"] | null {
  if (command === null) return null;
  return command.kind === "quit" ? "quit" : command.travel.kind === "entry" ? null : command.travel.kind;
}

const KEYS = [...new Set(BINDINGS.map(({ key }) => key)), "Q", "x", "tab", "escape", "up", "1", " "];
const event = fc.record({
  key: fc.constantFrom(...KEYS),
  kind: fc.constantFrom("press", "repeat", "release"),
  mods: fc.record({ ctrl: fc.boolean(), alt: fc.boolean(), shift: fc.boolean(), super: fc.boolean() }),
});

describe("the chord table", () => {
  it("answers every key event as commandFor does, typing or not", () => {
    fc.assert(
      fc.property(event, fc.boolean(), (asked, typing) => {
        expect(verdict(TABLE, asked, typing)).toBe(named(commandFor(asked, typing)));
      }),
      { numRuns: 5000 },
    );
  });

  it("quits on q only while no text field has focus, and on ctrl+c always", () => {
    expect(TABLE).toContainEqual({ key: "q", ctrl: false, alt: false, shift: false, whileTyping: false, command: "quit" });
    expect(TABLE).toContainEqual({ key: "c", ctrl: true, alt: false, shift: false, whileTyping: true, command: "quit" });
  });

  it("names each chord once", () => {
    const names = TABLE.map(({ key, ctrl, alt, shift }) => JSON.stringify([key, ctrl, alt, shift]));
    expect(new Set(names).size).toBe(names.length);
  });

  it("refuses a binding a chord cannot say", () => {
    const pressed = (command: Command) => (event: EngineKeyEvent, typing: boolean) =>
      event.kind === "release" ? null : typing ? command : null;
    expect(() => chordTable(BINDINGS, pressed({ kind: "quit" }))).toThrow(/only while typing/);
    const toEntry = (event: EngineKeyEvent): Command | null =>
      event.kind === "release" ? null : { kind: "travel", travel: { kind: "entry", index: 2 } };
    expect(() => chordTable(BINDINGS, toEntry)).toThrow(/numbered history entry/);
    const onRelease = (event: EngineKeyEvent): Command | null => (event.kind === "release" ? { kind: "quit" } : null);
    expect(() => chordTable(BINDINGS, onRelease)).toThrow(/on release/);
  });
});
