const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { hidden, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

// Each block is long enough to go to the lexer in a call of its own.
const block = (tag) => "```js\n" + `const ${tag} = 1;\n`.repeat(4000) + "```\n\n";
const doc = (version) => `# Title\n\n${block(`${version}a`)}${block(`${version}b`)}${block(`${version}c`)}`;
const file = path.join(userData, "README.md");
fs.writeFileSync(file, doc("old"));
const app = startApp(file);

// The tag of each code the lexer finished, in order. The first code lexes once `releaseFirst` is called.
const lexed = [];
let releaseFirst = null;
hidden.lex = async (code) => {
  const tag = /const (\w+) /.exec(code)[1];
  if (releaseFirst === null) await new Promise((resolve) => (releaseFirst = resolve));
  else await wait(10);
  lexed.push(tag);
  return [{ type: "keyword", start: 0, end: 5 }];
};
const coloured = () =>
  [...app.dom.window.document.querySelectorAll("main pre code")].filter((code) => code.innerHTML.includes("<span"));

test("a save stops the lexing of the code it replaced, past the call in flight", async () => {
  await app.show();
  assert.ok(await until(() => releaseFirst !== null), "the first code is being lexed");
  fs.writeFileSync(file, doc("new"));
  app.poll();
  await wait(300);
  releaseFirst();
  assert.ok(await until(() => coloured().length === 3 && /newa/.test(app.text())), "the new code is coloured");
  assert.deepEqual(lexed, ["olda", "newa", "newb", "newc"]);
});
