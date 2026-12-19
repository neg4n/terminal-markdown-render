import { JSDOM } from "jsdom";

import { createRenderer, type PageColors, type Render } from "../../src/render";

export const COLORS: PageColors = {
  bg: "#000000",
  fg: "#ffffff",
  muted: "#888888",
  accent: "#0000ff",
  hairline: "#444444",
  field: "#111111",
  red: "#ff0000",
  green: "#00ff00",
  yellow: "#ffff00",
  magenta: "#ff00ff",
  cyan: "#00ffff",
  scheme: "dark",
};

// Highlighting and diagrams run in the Electron window; here code stays unpainted and no diagram is drawn.
export function plainRenderer(): Render {
  return createRenderer({ highlight: async (codes) => codes.map(() => []), diagram: async () => null });
}

const render = plainRenderer();

// One window parses every page: jsdom holds on to each window it creates, even after close().
const { DOMParser, NodeFilter } = new JSDOM().window;

export function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

// The page as the window builds it from the rendered HTML.
export async function page(source: string): Promise<Document> {
  return parse(await render(source, "test", COLORS));
}

export function main(doc: Document): Element {
  const element = doc.querySelector("main");
  if (!element) throw new Error("the page has no <main>");
  return element;
}

export function ids(doc: Document): string[] {
  return [...main(doc).querySelectorAll("[id]")].map((element) => element.id);
}

export function lineMarkers(doc: Document): number[] {
  const walker = doc.createTreeWalker(main(doc), NodeFilter.SHOW_COMMENT);
  const lines: number[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const line = /^line:(\d+)$/.exec(node.nodeValue ?? "")?.[1];
    if (line !== undefined) lines.push(Number(line));
  }
  return lines;
}

export function inPageLinks(doc: Document): string[] {
  return [...main(doc).querySelectorAll('a[href^="#"]')].map((a) => decodeURIComponent(a.getAttribute("href")!.slice(1)));
}

export function texts(elements: Iterable<Element>): string[] {
  return [...elements].map((element) => element.textContent?.trim() ?? "");
}
