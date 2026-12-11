const assert = require("node:assert/strict");
const { test } = require("node:test");

const { renderBody, withoutAnchors } = require("./renderer");

test("known shortcodes become emoji, also next to text and to each other", async () => {
  const body = await renderBody(":tada: :+1: :thumbsup: :heart: and text:tada:no :+1::rocket:\n");
  assert.match(body, /<p>🎉 👍 👍 ❤️ and text🎉no 👍🚀<\/p>/);
});

test("unknown names and GitHub's image-only emoji stay text", async () => {
  const body = await renderBody(":not_an_emoji: :octocat: :shipit: :constructor:\n");
  assert.match(body, /<p>:not_an_emoji: :octocat: :shipit: :constructor:<\/p>/);
});

test("shortcodes in code, raw HTML, link destinations and autolinks stay as written", async () => {
  const source = [
    "`:tada:` [link](https://example.com/:tada:) <https://example.com/:tada:> <span title=\":tada:\">x</span>",
    "",
    "<div>:tada:</div>",
    "",
    "```",
    ":tada:",
    "```",
  ].join("\n");
  const body = await renderBody(source);
  assert.doesNotMatch(body, /🎉/);
  assert.match(body, /<code>:tada:<\/code>/);
  assert.match(body, /href="https:\/\/example.com\/:tada:">link<\/a>/);
  assert.match(body, /<a href="https:\/\/example.com\/:tada:">https:\/\/example.com\/:tada:<\/a>/);
  assert.match(body, /<div>:tada:<\/div>/);
});

test("a heading's id is made from the shortcode and its text shows the emoji", async () => {
  const body = withoutAnchors(await renderBody("## Hello :tada:\n\n## Emoji **:rocket:** here\n"));
  assert.match(body, /<h2 id="hello-tada">Hello 🎉<\/h2>/);
  assert.match(body, /<h2 id="emoji-rocket-here">Emoji <strong>🚀<\/strong> here<\/h2>/);
});
