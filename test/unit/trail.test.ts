import { expect, it } from "vitest";

import { trailOf } from "../../src/trail";

const doc = (name: string) => `md://local/home/me/${name}`;
const [a, b, c] = ["a.md", "b.md", "c.md"].map(doc) as [string, string, string];

it("joins entries of one document that differ by fragment into one stop, each targeting the entry nearest the active one", () => {
  const urls = [a, `${a}#x`, b, `${b}#y`, c];
  expect(trailOf(urls, 2)).toEqual({
    older: [{ label: "a.md", entry: 1 }],
    current: "b.md",
    newer: [{ label: "c.md", entry: 4 }],
  });
});

it("shows parent folders only for names that two documents share", () => {
  const urls = [doc("x/README.md"), doc("y/README.md"), doc("notes.md")];
  expect(trailOf(urls, 2)?.older.map(({ label }) => label)).toEqual(["x/README.md", "y/README.md"]);
  expect(trailOf(urls, 2)?.current).toBe("notes.md");
});

it("decodes labels and leaves out entries that are not documents", () => {
  const urls = ["about:blank", doc("my%20notes.md")];
  expect(trailOf(urls, 1)).toEqual({ older: [], current: "my notes.md", newer: [] });
  expect(trailOf(urls, 0)).toBeNull();
});
