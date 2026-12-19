const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { entryFor } = require("../dist/history.js");
const { BINDINGS, commandFor, keyName } = require("../dist/keys.js");

const NO_MODS = { shift: false, alt: false, ctrl: false, super: false };
const press = (key, mods = {}, kind = "press", typing = false) =>
  commandFor({ key, kind, mods: { ...NO_MODS, ...mods } }, typing);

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
    [["left", { alt: true }], OLDER],
    [["left", { alt: true }, "repeat"], OLDER],
    [["left", { alt: true }, "release"], null],
    [["right", { alt: true }], NEWER],
    [["[", { ctrl: true }], OLDER],
    [["]", { ctrl: true }], NEWER],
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
    ["left"],
    ["right"],
    ["left", { ctrl: true }],
    ["left", { alt: true, ctrl: true }],
    ["left", { super: true }],
    ["escape"],
    ["["],
    ["[", { alt: true }],
  ];
  for (const event of cases) assert.equal(press(...event), null, JSON.stringify(event));
});

test("while a text field has focus, keys without ctrl are typed and ctrl keys still act", () => {
  const typing = (key, mods = {}) => press(key, mods, "press", true);
  assert.equal(typing("q"), null);
  assert.equal(typing("q", { shift: true }), null);
  assert.deepEqual(typing("c", { ctrl: true }), QUIT);
  assert.deepEqual(typing("o", { ctrl: true }), OLDER);
  assert.deepEqual(typing("i", { ctrl: true }), NEWER);
  assert.equal(typing("left", { alt: true }), null);
  assert.equal(typing("right", { alt: true }), null);
  assert.deepEqual(typing("[", { ctrl: true }), OLDER);
  assert.deepEqual(typing("]", { ctrl: true }), NEWER);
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

const root = path.join(__dirname, "..");
const docs = {
  "README.md": fs.readFileSync(path.join(root, "README.md"), "utf8"),
  "the skill": fs.readFileSync(path.join(root, "skills", "terminal-markdown-render", "SKILL.md"), "utf8"),
};

test("every key is in the README and the skill", () => {
  for (const [name, text] of Object.entries(docs)) {
    for (const binding of BINDINGS) {
      assert.ok(text.includes(`\`${keyName(binding)}\``), `${name} names ${keyName(binding)}`);
    }
  }
});

test("every key is in the usage text", () => {
  const usage = spawnSync(process.execPath, [path.join(root, "dist", "cli.js"), "--help"], { encoding: "utf8" }).stdout;
  for (const binding of BINDINGS) {
    const name = keyName(binding).replace(/[+[\]]/g, "\\$&");
    assert.match(usage, new RegExp(`(?<![\\w+])${name}(?![\\w+])`), `the usage names ${keyName(binding)}`);
  }
});
