import fs from "node:fs";
import path from "node:path";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { entryFor, type Travel } from "../../src/history";
import { BINDINGS, commandFor, keyName } from "../../src/keys";

const QUIT = { kind: "quit" };
const OLDER = { kind: "travel", travel: { kind: "older" } };
const NEWER = { kind: "travel", travel: { kind: "newer" } };

type Mods = Partial<Record<"shift" | "alt" | "ctrl" | "super", boolean>>;

function press(key: string, mods: Mods = {}, { kind = "press", typing = false } = {}) {
  const event = { kind, key, mods: { shift: false, alt: false, ctrl: false, super: false, ...mods } };
  return commandFor(event as Parameters<typeof commandFor>[0], typing);
}

describe("key bindings", () => {
  it.each([
    ["q", {}, QUIT],
    ["c", { ctrl: true }, QUIT],
    ["o", { ctrl: true }, OLDER],
    ["i", { ctrl: true }, NEWER],
    ["left", { alt: true }, OLDER],
    ["right", { alt: true }, NEWER],
    ["[", { ctrl: true }, OLDER],
    ["]", { ctrl: true }, NEWER],
  ] as const)("%s with %j runs its command on press and on repeat", (key, mods, command) => {
    expect(press(key, mods)).toEqual(command);
    expect(press(key, mods, { kind: "repeat" })).toEqual(command);
    expect(press(key, mods, { kind: "release" })).toBeNull();
  });

  it.each([
    ["tab", {}],
    ["tab", { ctrl: true }],
    ["o", {}],
    ["c", {}],
    ["c", { ctrl: true, shift: true }],
    ["q", { ctrl: true }],
    ["q", { alt: true }],
    ["q", { super: true }],
    ["o", { ctrl: true, alt: true }],
    ["j", {}],
    ["left", {}],
    ["right", {}],
    ["left", { ctrl: true }],
    ["left", { alt: true, ctrl: true }],
    ["left", { super: true }],
    ["escape", {}],
    ["[", {}],
    ["[", { alt: true }],
  ] as const)("%s with %j reaches the page", (key, mods) => {
    expect(press(key, mods)).toBeNull();
  });

  it("types plain keys into a focused text field, while ctrl keys still act", () => {
    expect(press("q", {}, { typing: true })).toBeNull();
    expect(press("c", { ctrl: true }, { typing: true })).toEqual(QUIT);
    expect(press("o", { ctrl: true }, { typing: true })).toEqual(OLDER);
    expect(press("left", { alt: true }, { typing: true })).toBeNull();
    expect(press("right", { alt: true }, { typing: true })).toBeNull();
    expect(press("[", { ctrl: true }, { typing: true })).toEqual(OLDER);
  });

  it.each(["README.md", "skills/terminal-markdown-render/SKILL.md"])("every key is named in %s", (file) => {
    const text = fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8");
    for (const binding of BINDINGS) expect(text).toContain(`\`${keyName(binding)}\``);
  });
});

describe("history steps", () => {
  it.each([
    [{ kind: "older" }, 2, 5, 1],
    [{ kind: "newer" }, 2, 5, 3],
    [{ kind: "older" }, 0, 5, null],
    [{ kind: "newer" }, 4, 5, null],
    [{ kind: "entry", index: 0 }, 3, 5, 0],
    [{ kind: "entry", index: 3 }, 3, 5, null],
    [{ kind: "entry", index: 5 }, 3, 5, null],
    [{ kind: "entry", index: 1.5 }, 3, 5, null],
  ] satisfies [Travel, number, number, number | null][])("%j from %i of %i goes to %s", (travel, active, length, target) => {
    expect(entryFor(travel, active, length)).toBe(target);
  });

  it("never targets an entry outside the history or the active one", () => {
    const travel = fc.oneof(
      fc.constant<Travel>({ kind: "older" }),
      fc.constant<Travel>({ kind: "newer" }),
      fc.oneof(fc.integer(), fc.double()).map((index): Travel => ({ kind: "entry", index })),
    );
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 50 }), fc.nat(), travel, (length, at, step) => {
        const active = at % length;
        const target = entryFor(step, active, length);
        if (target === null) return;
        expect(Number.isInteger(target)).toBe(true);
        expect(target).toBeGreaterThanOrEqual(0);
        expect(target).toBeLessThan(length);
        expect(target).not.toBe(active);
      }),
    );
  });
});
