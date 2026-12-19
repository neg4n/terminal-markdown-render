import { expect, it } from "vitest";

import { copyHref, historyHref, parsePageLink } from "../../src/page-links";

it("reads back the links the page writes", () => {
  expect(parsePageLink(copyHref(3))).toEqual({ kind: "copy", block: 3 });
  expect(parsePageLink(historyHref(0))).toEqual({ kind: "travel", entry: 0 });
});

// A command link that names nothing is still a command, so the pane never navigates to it.
it.each(["md://copy/0", "md://copy/", "md://copy/01", "md://copy/1?x", "md://copy/1#x", "md://history/-1", "md://history/1/2", "md://copy/9999999999"])(
  "treats %s as a malformed command",
  (url) => {
    expect(parsePageLink(url)).toEqual({ kind: "malformed" });
  },
);

it.each(["https://example.com/", "md://local/a.md", "md://other/1", "not a url"])("leaves %s alone", (url) => {
  expect(parsePageLink(url)).toBeNull();
});
