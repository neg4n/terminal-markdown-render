import { describe, expect, it } from "vitest";

import { NestingTooDeep } from "../../src/nesting";
import { COLORS, ids, inPageLinks, lineMarkers, main, page, parse, plainRenderer, texts } from "./page";

describe("GitHub Flavored Markdown", () => {
  it("renders a table with its header and cells", async () => {
    const doc = await page("| a | b |\n|---|:-:|\n| 1 | 2 |\n");
    expect(texts(doc.querySelectorAll("table thead th"))).toEqual(["a", "b"]);
    expect(texts(doc.querySelectorAll("table tbody td"))).toEqual(["1", "2"]);
  });

  it("renders task list items as disabled checkboxes that keep their state", async () => {
    const doc = await page("- [x] done\n- [ ] todo\n");
    const boxes = [...doc.querySelectorAll<HTMLInputElement>("li input[type=checkbox]")];
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
  });

  it("renders strikethrough and bare URLs as links", async () => {
    const doc = await page("~~gone~~ see www.example.com and https://example.org/a\n");
    expect(doc.querySelector("del")?.textContent).toBe("gone");
    expect([...doc.querySelectorAll("main p a")].map((a) => a.getAttribute("href"))).toEqual([
      "http://www.example.com",
      "https://example.org/a",
    ]);
  });

  it("links bare email addresses and addresses after a scheme, also inside words with underscores", async () => {
    const doc = await page("a_b foo_bar@x.org, mailto:me@x.org, xmpp:me@x.org and HTTPS://x.org/a_b_c\n");
    expect([...doc.querySelectorAll("main p a")].map((a) => a.getAttribute("href"))).toEqual([
      "mailto:foo_bar@x.org",
      "mailto:me@x.org",
      "xmpp:me@x.org",
      "HTTPS://x.org/a_b_c",
    ]);
  });
});

describe("headings", () => {
  it("get unique slug ids and a permalink to themselves", async () => {
    const doc = await page("# Hello World\n\n## Hello World\n\n### Hello World\n");
    const headings = [...doc.querySelectorAll("h1, h2, h3")];
    expect(headings.map((h) => h.id)).toEqual(["hello-world", "hello-world-1", "hello-world-2"]);
    for (const heading of headings) {
      expect(heading.querySelector("a.anchor")?.getAttribute("href")).toBe(`#${heading.id}`);
    }
  });

  it("number their ids from scratch in each document", async () => {
    const render = plainRenderer();
    await render("# A\n", "t", COLORS);
    const doc = parse(await render("# A\n", "t", COLORS));
    expect(doc.querySelector("h1")?.id).toBe("a");
  });

  it("do not take an id that raw HTML before them already has", async () => {
    const doc = await page('<b id="intro">x</b>\n\n# Intro\n');
    expect(doc.querySelector("h1")?.id).toBe("intro-1");
    expect(doc.querySelector("h1 a.anchor")?.getAttribute("href")).toBe("#intro-1");
  });
});

describe("footnotes", () => {
  const notes = "One[^a] two[^b] again[^a].\n\n[^b]: Bee.\n[^a]: Ay.\n";

  it("number notes by first reference and link both ways", async () => {
    const doc = await page(notes);
    const refs = [...doc.querySelectorAll("sup a[data-footnote-ref]")];
    expect(texts(refs)).toEqual(["1", "2", "1"]);
    expect(texts(doc.querySelectorAll("section.footnotes li"))).toEqual([
      expect.stringContaining("Ay."),
      expect.stringContaining("Bee."),
    ]);
    const backLinks = [...doc.querySelectorAll("a[data-footnote-backref]")].map((a) => a.getAttribute("href")!.slice(1));
    expect(new Set(backLinks)).toEqual(new Set(refs.map((ref) => ref.id)));
  });

  it("drop unreferenced notes and leave references without a note as text", async () => {
    const doc = await page("Text[^missing].\n\n[^unused]: never cited\n");
    expect(doc.querySelector("section.footnotes")).toBeNull();
    expect(main(doc).textContent).toContain("[^missing]");
  });

  // Issue #10: alt text is plain text, so a reference there has no link for a back link to point at.
  it("give a reference in image alt text no back link", async () => {
    const doc = await page("![see [^a]](x.png) and text[^a]\n\n[^a]: note\n");
    const pageIds = new Set(ids(doc));
    const backLinks = [...doc.querySelectorAll("a[data-footnote-backref]")];
    expect(backLinks).toHaveLength(1);
    for (const target of inPageLinks(doc)) expect(pageIds).toContain(target);
  });

  // Issue #6: one note cited about 130,000 times overflowed the stack.
  it("render a note cited 200,000 times", async () => {
    const html = await plainRenderer()(`${"[^k]".repeat(200_000)}\n\n[^k]: note\n`, "t", COLORS);
    // Parsing 200,000 links into a DOM takes seconds, so they are counted in the HTML.
    expect(html.match(/data-footnote-ref/g)).toHaveLength(200_000);
  }, 30_000);

  // Issue #9: a raw element with a footnote's id made the page hold the id twice.
  it.each([
    'Text[^a] and <b id="fn-a">bold</b>.\n\n[^a]: note\n',
    '<b id="fnref-a">x</b> Text[^a]\n\n[^a]: note\n',
    'Text[^a]\n\n[^a]:<li id="fn-a">\n',
  ])("keep their ids when raw HTML claims them: %j", async (source) => {
    const doc = await page(source);
    expect(doc.querySelectorAll("#fn-a")).toHaveLength(1);
    expect(doc.querySelector("#fn-a")?.closest("section.footnotes")).not.toBeNull();
    expect(doc.querySelector("#fnref-a")?.matches("a[data-footnote-ref]")).toBe(true);
  });
});

it("renders an alert with its kind and a custom title", async () => {
  const doc = await page("> [!WARNING]\n> Mind the *gap*.\n\n> [!TIP] Shortcut\n> Keys.\n\n> plain\n");
  const alerts = [...doc.querySelectorAll(".markdown-alert")];
  expect(alerts.map((alert) => alert.classList.contains("markdown-alert-warning"))).toEqual([true, false]);
  expect(texts(doc.querySelectorAll(".markdown-alert-title"))).toEqual(["Warning", "Shortcut"]);
  expect(alerts[0]?.querySelector("em")?.textContent).toBe("gap");
  expect(doc.querySelectorAll("blockquote")).toHaveLength(1);
});

describe("front matter", () => {
  it("shows a YAML mapping as a table of keys and values", async () => {
    const doc = await page("---\ntitle: Example <b>\ntags: [a, b]\n---\n\n# After\n");
    const table = main(doc).querySelector("table")!;
    expect(texts(table.querySelectorAll(":scope > thead th"))).toEqual(["title", "tags"]);
    expect(table.querySelector("td")?.textContent).toBe("Example <b>");
    expect(texts(table.querySelectorAll("td table td"))).toEqual(["a", "b"]);
    expect(doc.querySelector("hr")).toBeNull();
  });

  it("shows front matter that is not a mapping as YAML code", async () => {
    const doc = await page("---\n[unclosed\n---\n\nAfter\n");
    expect(doc.querySelector("pre code")?.textContent).toContain("[unclosed");
  });
});

it("turns known emoji shortcodes into emoji, but not in code", async () => {
  const doc = await page(":smile: :not_an_emoji: `:smile:`\n");
  expect(doc.querySelector("p")?.textContent).toBe("😄 :not_an_emoji: :smile:");
});

describe("sanitization", () => {
  it.each([
    ["a script element", "<script>alert(1)</script>\n"],
    ["an event handler", '<img src="x.png" onerror="alert(1)">\n'],
    ["a javascript: link", "[click](javascript:alert(1))\n"],
    ["a raw javascript: link", '<a href="javascript:alert(1)">click</a>\n'],
    ["an svg handler", '<svg><a onclick="alert(1)">x</a></svg>\n'],
    ["an iframe", '<iframe src="https://example.com"></iframe>\n'],
  ])("removes %s", async (_name, source) => {
    const body = main(await page(source));
    expect(body.querySelectorAll("script, iframe")).toHaveLength(0);
    for (const element of body.querySelectorAll("*")) {
      for (const { name, value } of element.attributes) {
        expect(name).not.toMatch(/^on/i);
        expect(value).not.toMatch(/^\s*javascript:/i);
      }
    }
  });

  it("escapes HTML special characters in text and in the title", async () => {
    const html = await plainRenderer()("a < b && c > d\n", "<title>", COLORS);
    const doc = parse(html);
    expect(doc.title).toBe("<title>");
    expect(doc.querySelector("main p")?.textContent).toBe("a < b && c > d");
  });
});

describe("line markers", () => {
  const lineCount = (source: string) => source.split("\n").length - (source.endsWith("\n") ? 1 : 0);

  it("mark each top-level block at its source line and end one past the last line", async () => {
    expect(lineMarkers(await page("# Title\n\npara\n\n- a\n\n  nested\n"))).toEqual([1, 3, 5, 8]);
  });

  // Issues #8 and #12: raw HTML that moves blocks, and an item holding only a no-break space.
  it.each(["<table>\n\n<div>\n\nx\n\ny\n", "a\n\n<table>\n\n<code>\n\n/\n\nb\n", "* \u00a0\n\nnext\n"])(
    "increase strictly in page order: %j",
    async (source) => {
      const lines = lineMarkers(await page(source));
      expect(lines[0]).toBe(1);
      expect(lines.at(-1)).toBe(lineCount(source) + 1);
      lines.slice(1).forEach((line, i) => expect(line).toBeGreaterThan(lines[i]!));
    },
  );

  it("number copy buttons in page order when raw HTML moves code blocks", async () => {
    const doc = await page("<table><td>\n\n    first\n<tr>\n\n    second\n");
    const blocks = [...doc.querySelectorAll(".code-block")].map((block) => [
      block.querySelector("code")?.textContent?.trim(),
      block.querySelector("a.copy")?.getAttribute("href"),
    ]);
    expect(blocks).toEqual([
      ["second", "md://copy/1"],
      ["first", "md://copy/2"],
    ]);
  });
});

// Issue #11: in a page with unbalanced raw HTML, a raw <pre> lost a leading blank line.
it.each(["<pre>\n\n\nd", "<pre>\nd\n\n<b>x", "<pre>\n\nd</pre>\n\n<div>\n"])(
  "keeps the blank lines a raw <pre> starts with: %j",
  async (source) => {
    const asWritten = parse(source).querySelector("pre")?.textContent;
    expect((await page(source)).querySelector("pre")?.textContent).toBe(asWritten);
  },
);

describe("nesting limit", () => {
  const quote = (depth: number) => Array.from({ length: depth }, (_, i) => `${">".repeat(i + 1)} a`).join("\n") + "\n";
  const list = (depth: number) => Array.from({ length: depth }, (_, i) => `${" ".repeat(2 * i)}- a`).join("\n") + "\n";

  it("renders documents nested 100 levels deep", async () => {
    expect(main(await page(quote(100))).querySelectorAll("blockquote")).toHaveLength(100);
    expect(main(await page(list(100))).querySelectorAll("ul")).toHaveLength(100);
  });

  it.each([
    ["quotes 101 deep", quote(101)],
    ["a list 101 deep", list(101)],
    ["notes defined in notes 101 deep", `${"[^a]: ".repeat(101)}x\n\ny[^a]\n`],
    ["raw HTML 513 elements deep", `a ${"<span>".repeat(513)}\n`],
    // Issue #5: megabytes of these used to take seconds and hundreds of MB before the refusal.
    ["a 4 MB chain of list items", list(2000)],
    ["a 1,400-line quote pyramid", quote(1400)],
  ])("refuses %s", async (_name, source) => {
    await expect(plainRenderer()(source, "t", COLORS)).rejects.toBeInstanceOf(NestingTooDeep);
  });

  it.each([
    // Issue #7: a browser closes each <span> at the end of its paragraph.
    ["unclosed spans in 2,000 paragraphs", "a <span> b\n\n".repeat(2000)],
    ["a deep quote inside a code fence", `\`\`\`\n${quote(150)}\`\`\`\n`],
    ["a deep quote inside a math block", `$$\n${quote(150)}$$\n`],
    // Issue #58: a list item that opens an HTML block turns the deep lines after it into HTML.
    ["deep lines in the HTML block of an ordered item", `1. <div>\n    > > - b c\n   ${"- > ".repeat(100)}x y z\n`],
    ["deep lines in the HTML block of an item with a ) marker", `2) <div>\n   ${"- > ".repeat(100)}x\n`],
    ["deep lines in the HTML block of an ordered item in a list", `- 1. <div>\n     ${"- > ".repeat(100)}x\n`],
  ])("renders %s, which only looks deep", async (_name, source) => {
    await expect(page(source)).resolves.toBeDefined();
  });

  // Issue #57: each quote marker before a character other than a letter or digit used to double the render time.
  it("renders a line of quote markers before a tag in linear time", async () => {
    await page("> a\n");
    const started = performance.now();
    await page(`${"> ".repeat(27)}<div>\n`);
    expect(performance.now() - started).toBeLessThan(250);
    expect(main(await page(`${"> ".repeat(100)}<div>\n`)).querySelectorAll("blockquote")).toHaveLength(100);
  });
});

// Issue #4: these took marked from 8 to 18 seconds, and the last one threw a RangeError.
describe("emphasis delimiters", () => {
  const letters = (text: string) => text.replace(/[\s*_]/g, "");

  it.each([
    ["*a_ repeated 8,000 times", "*a_".repeat(8000)],
    ["_a repeated 64,000 times", "_a".repeat(64000)],
    ["a_b_ repeated 32,000 times", "a_b_".repeat(32000)],
    ["2,895 asterisks, 0; and 4,549 asterisks", `${"*".repeat(2895)}0;${"*".repeat(4549)}\n`],
  ])("renders %s in under a second with all its text", async (_name, source) => {
    const started = performance.now();
    const doc = await page(source);
    const took = performance.now() - started;
    expect(letters(main(doc).textContent ?? "")).toBe(letters(source));
    expect(took).toBeLessThan(1000);
  }, 120_000);

  it("keeps the emphasis of a paragraph with 400 delimiters, eight times the busiest of 69,000 real documents", async () => {
    const doc = await page("*a* _b_ ".repeat(100) + "\n");
    expect(main(doc).querySelectorAll("em")).toHaveLength(200);
  });

  it("shows the delimiters of a paragraph with thousands of them as written, and only that paragraph", async () => {
    const doc = await page("*a* ".repeat(1000) + "`*b*` **c**\n\n*d*\n");
    const [crowded, next] = main(doc).querySelectorAll("p");
    expect(crowded?.querySelectorAll("em, strong")).toHaveLength(0);
    expect(crowded?.textContent).toMatch(/^\*a\* \*a\* .* \*b\* \*\*c\*\*$/);
    expect(crowded?.querySelector("code")?.textContent).toBe("*b*");
    expect(next?.querySelector("em")?.textContent).toBe("d");
  });
});

describe("math", () => {
  it("typesets inline and display formulas, but not dollar amounts", async () => {
    const doc = await page("$x^2$ costs $5 and $6\n\n$$\ny\n$$\n");
    expect(doc.querySelectorAll(".katex")).toHaveLength(2);
    expect(doc.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(main(doc).textContent).toContain("costs $5 and $6");
  });

  // Issue #13: without a page total, 200 KB of formulas became a 30 MB page.
  it("shows formulas as source once the page's typeset math passes its budget", async () => {
    const tex = (i: number) => `${"x+".repeat(4990)}y_{${i}}`;
    const source = Array.from({ length: 20 }, (_, i) => `$${tex(i)}$`).join("\n\n") + "\n";
    const html = await plainRenderer()(source, "t", COLORS);
    const typeset = [...parse(html).querySelectorAll("main p")].map((p) => p.querySelector(".katex") !== null);
    expect(typeset[0]).toBe(true);
    expect(typeset.at(-1)).toBe(false);
    expect(typeset).toEqual(typeset.map((_, i) => i < typeset.indexOf(false)));
    expect(html.length).toBeLessThan(10_000_000);
  }, 30_000);
});
