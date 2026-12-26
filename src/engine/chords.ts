// The key table the runtime acts on by itself, so q quits while the engine is busy. It is computed by asking the real
// commandFor about every key a binding names, with every set of modifiers, typing or not: the runtime holds no policy.
import type { EngineKeyEvent, KeyMods } from "@zenbu-labs/pixel";

import type { Binding, Command } from "../keys";
import type { Chord } from "./protocol";

type CommandFor = (event: EngineKeyEvent, typing: boolean) => Command | null;

const FLAGS = [false, true] as const;

const MODIFIER_SETS: readonly KeyMods[] = FLAGS.flatMap((ctrl) =>
  FLAGS.flatMap((alt) => FLAGS.flatMap((shift) => FLAGS.map((cmd) => ({ ctrl, alt, shift, super: cmd })))),
);

// A key held down repeats; the runtime treats a repeat as a press, so both must answer alike.
const ACTING_KINDS = ["press", "repeat"] as const;

export function chordTable(bindings: readonly Binding[], commandFor: CommandFor): Chord[] {
  const chords: Chord[] = [];
  for (const key of new Set(bindings.map((binding) => binding.key))) {
    for (const mods of MODIFIER_SETS) {
      const asked = (typing: boolean): Chord["command"] | null => answerFor(commandFor, key, mods, typing);
      const typing = asked(true);
      const idle = asked(false);
      const where = describe(key, mods);
      if (idle === null && typing === null) continue;
      if (mods.super) throw new Error(`${where} has a command, and a chord cannot name super`);
      if (idle === null) throw new Error(`${where} acts only while typing, which a chord cannot say`);
      if (typing !== null && typing !== idle) throw new Error(`${where} means ${idle}, and ${typing} while typing`);
      const { ctrl, alt, shift } = mods;
      chords.push({ key, ctrl, alt, shift, whileTyping: typing !== null, command: idle });
    }
  }
  return chords;
}

function answerFor(commandFor: CommandFor, key: string, mods: KeyMods, typing: boolean): Chord["command"] | null {
  const [first, ...rest] = ACTING_KINDS.map((kind) => chordCommand(commandFor({ key, kind, mods }, typing)));
  for (const other of rest) {
    if (other !== first) throw new Error(`${describe(key, mods)} answers a press and a repeat differently`);
  }
  if (commandFor({ key, kind: "release", mods }, typing) !== null) {
    throw new Error(`${describe(key, mods)} acts on release, which a chord cannot say`);
  }
  return first ?? null;
}

function chordCommand(command: Command | null): Chord["command"] | null {
  if (command === null) return null;
  if (command.kind === "quit") return "quit";
  switch (command.travel.kind) {
    case "older":
      return "older";
    case "newer":
      return "newer";
    case "entry":
      throw new Error("a key cannot travel to a numbered history entry");
  }
}

function describe(key: string, mods: KeyMods): string {
  const names = (["ctrl", "alt", "shift", "super"] as const).filter((name) => mods[name]);
  return [...names, key].join("+");
}
