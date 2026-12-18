import type { DefaultTreeAdapterMap } from "parse5";

import { lazy } from "./lazy";

type Settle = (html: string) => string;
type ParentNode = DefaultTreeAdapterMap["parentNode"];

const DROPS_LEADING_NEWLINE = new Set(["pre", "listing", "textarea"]);

const htmlTree = lazy<Settle>(async () => {
  const { defaultTreeAdapter, html, parseFragment, serialize } = await import("parse5");
  const context = defaultTreeAdapter.createElement("div", html.NS.HTML, []);
  return (source) => {
    const fragment = parseFragment(context, source, {});
    keepLeadingNewlines(fragment);
    return serialize(fragment);
  };
});

function keepLeadingNewlines(root: ParentNode): void {
  const stack: ParentNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if ("tagName" in node && DROPS_LEADING_NEWLINE.has(node.tagName)) {
      const first = node.childNodes[0];
      if (first !== undefined && "value" in first && first.value.startsWith("\n")) first.value = "\n" + first.value;
    }
    for (const child of node.childNodes) if ("childNodes" in child) stack.push(child);
    if ("content" in node) stack.push(node.content);
  }
}

export async function settle(html: string): Promise<string> {
  return (await htmlTree.load())(html);
}
