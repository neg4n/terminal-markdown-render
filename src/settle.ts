import type { DefaultTreeAdapterMap } from "parse5";

import { lazy } from "./lazy";
import { NestingTooDeep } from "./nesting";
import { copyHref, parsePageLink } from "./page-links";
import { LINE_MARKER } from "./page-parts";
import { BLINK_MAX_TREE_DEPTH } from "./raw-elements";

type Settle = (html: string) => string;
type Node = DefaultTreeAdapterMap["node"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];

interface Marker {
  node: Node;
  parent: ParentNode;
  line: number;
}

interface CopyButton {
  href: Element["attrs"][number];
  block: number;
}

const FRAGMENT_ROOT = 1;
const DROPS_LEADING_NEWLINE = new Set(["pre", "listing", "textarea"]);
const MARKER = new RegExp(`^${LINE_MARKER}(\\d+)$`);

const htmlTree = lazy<Settle>(async () => {
  const { defaultTreeAdapter, html, parseFragment, serialize } = await import("parse5");
  const context = defaultTreeAdapter.createElement("div", html.NS.HTML, []);
  return (source) => {
    let open = 0;
    const treeAdapter = {
      ...defaultTreeAdapter,
      onItemPush(): void {
        open += 1;
        if (open > FRAGMENT_ROOT + BLINK_MAX_TREE_DEPTH) throw new NestingTooDeep();
      },
      onItemPop(): void {
        open -= 1;
      },
    };
    const fragment = parseFragment(context, source, { treeAdapter });
    const { markers, buttons } = mend(fragment);
    dropMarkersOutOfOrder(markers);
    numberInPageOrder(buttons);
    return serialize(fragment);
  };
});

function mend(root: ParentNode): { markers: Marker[]; buttons: CopyButton[] } {
  const markers: Marker[] = [];
  const buttons: CopyButton[] = [];
  const stack: Node[] = [...root.childNodes].reverse();
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if ("data" in node) {
      const line = MARKER.exec(node.data)?.[1];
      if (line !== undefined && node.parentNode !== null) markers.push({ node, parent: node.parentNode, line: Number(line) });
    }
    if (!("tagName" in node)) continue;
    if (DROPS_LEADING_NEWLINE.has(node.tagName)) keepLeadingNewline(node);
    const button = copyButton(node);
    if (button !== null) buttons.push(button);
    for (let index = node.childNodes.length - 1; index >= 0; index--) {
      const child = node.childNodes[index];
      if (child !== undefined) stack.push(child);
    }
  }
  return { markers, buttons };
}

function keepLeadingNewline(element: Element): void {
  const first = element.childNodes[0];
  if (first !== undefined && "value" in first && first.value.startsWith("\n")) first.value = "\n" + first.value;
}

function copyButton(element: Element): CopyButton | null {
  if (element.tagName !== "a") return null;
  if (!element.attrs.some(({ name, value }) => name === "class" && value === "copy")) return null;
  const href = element.attrs.find(({ name }) => name === "href");
  const link = href === undefined ? null : parsePageLink(href.value);
  return href !== undefined && link?.kind === "copy" ? { href, block: link.block } : null;
}

function dropMarkersOutOfOrder(markers: readonly Marker[]): void {
  const kept = new Set(longestIncreasing(markers.map(({ line }) => line)));
  const dropped = new Set<Node>();
  const parents = new Set<ParentNode>();
  markers.forEach(({ node, parent }, index) => {
    if (kept.has(index)) return;
    dropped.add(node);
    parents.add(parent);
  });
  for (const parent of parents) parent.childNodes = parent.childNodes.filter((child) => !dropped.has(child));
}

function longestIncreasing(values: readonly number[]): number[] {
  const tails: number[] = [];
  const previous: number[] = [];
  values.forEach((value, index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((values[tails[middle] ?? 0] ?? 0) < value) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? (tails[low - 1] ?? -1) : -1;
    tails[low] = index;
  });
  const picked: number[] = [];
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index] ?? -1) picked.push(index);
  return picked.reverse();
}

function numberInPageOrder(buttons: readonly CopyButton[]): void {
  const blocks = buttons.map(({ block }) => block).sort((a, b) => a - b);
  buttons.forEach(({ href }, index) => {
    const block = blocks[index];
    if (block !== undefined) href.value = copyHref(block);
  });
}

export async function settle(html: string): Promise<string> {
  return (await htmlTree.load())(html);
}
