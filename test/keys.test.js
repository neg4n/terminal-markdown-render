const assert = require("node:assert/strict");
const { test } = require("node:test");

const { entryFor } = require("../dist/history.js");
const { commandFor } = require("../dist/keys.js");

const NO_MODS = { shift: false, alt: false, ctrl: false, super: false };
const press = (key, mods = {}, kind = "press") => commandFor({ key, kind, mods: { ...NO_MODS, ...mods } });

const QUIT = { kind: "quit" };
const OLDER = { kind: "travel", travel: { kind: "older" } };
const NEWER = { kind: "travel", travel: { kind: "newer" } };

test("keys map to commands on press and repeat, never on release", () => {
  const cases = [
    [["q"], QUIT],
    [["q", {}, "repeat"], QUIT],
    [["q", {}, "release"], null],
    [["c", { ctrl: true }], QUIT],
    [["o", { ctrl: true }], OLDER],
    [["o", { ctrl: true }, "repeat"], OLDER],
    [["o", { ctrl: true }, "release"], null],
    [["i", { ctrl: true }], NEWER],
    [["i", { ctrl: true }, "release"], null],
  ];
  for (const [event, command] of cases) assert.deepEqual(press(...event), command, JSON.stringify(event));
});

test("tab, plain letters and other modifiers do nothing", () => {
  const cases = [
    ["tab"],
    ["tab", { ctrl: true }],
    ["o"],
    ["i"],
    ["c"],
    ["q", { ctrl: true }],
    ["q", { alt: true }],
    ["q", { super: true }],
    ["o", { ctrl: true, alt: true }],
    ["i", { ctrl: true, super: true }],
    ["j"],
  ];
  for (const event of cases) assert.equal(press(...event), null, JSON.stringify(event));
});

test("a step goes one entry from the active one and stops at either end", () => {
  const older = { kind: "older" };
  const newer = { kind: "newer" };
  assert.equal(entryFor(older, 2, 3), 1);
  assert.equal(entryFor(newer, 0, 3), 1);
  assert.equal(entryFor(older, 0, 3), null);
  assert.equal(entryFor(newer, 2, 3), null);
  assert.equal(entryFor(older, 0, 1), null);
  assert.equal(entryFor(newer, 0, 1), null);
});
