import { OUTLINE_ID } from "./page-ids";
import { LINE_MARKER } from "./page-parts";
import type { Patch } from "./plan";

export interface Mark {
  line: number;
  top: number;
  hidesNext: boolean;
}

export interface PatchCall extends Patch {
  generation: number;
  nextGeneration: number;
}

interface PageApi {
  generation: number;
  marks(): Mark[];
  topLine(): number;
  scrollToLine(line: number): number;
  patch(change: PatchCall): boolean;
}

interface PageIds {
  outline: string;
  generationMeta: string;
  lineMarker: string;
}

const PAGE = `globalThis[Symbol.for("terminal-markdown-render")]`;
const GENERATION_META = "tmr.generation";

// Sent to the page as its source text: it may use only its parameter, what it declares and the page's globals.
function pageApi(ids: PageIds): PageApi {
  const api: PageApi = { generation: stamp(), marks, topLine, scrollToLine, patch };

  function stamp(): number {
    const meta = document.head?.querySelector(`meta[name="${ids.generationMeta}"]`);
    return meta ? Number(meta.getAttribute("content")) : 0;
  }

  function isComment(node: Node): node is Comment {
    return node.nodeType === Node.COMMENT_NODE;
  }

  function isElement(node: Node): node is Element {
    return node.nodeType === Node.ELEMENT_NODE;
  }

  function lineOf(text: string): number | null {
    if (!text.startsWith(ids.lineMarker)) return null;
    const digits = text.slice(ids.lineMarker.length);
    return /^\d+$/.test(digits) ? Number(digits) : null;
  }

  function marks(): Mark[] {
    const main = document.querySelector("main");
    if (!main) return [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_COMMENT);
    const marks: Mark[] = [];
    let last = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!isComment(node)) continue;
      const line = lineOf(node.data);
      if (line === null || line <= last) continue;
      let next = node.nextElementSibling;
      for (let parent = node.parentElement; !next && parent && parent !== main; parent = parent.parentElement) {
        next = parent.nextElementSibling;
      }
      if (next && !isShown(next)) {
        const previous = marks.at(-1);
        if (previous) previous.hidesNext = true;
        continue;
      }
      const top = next ? next.getBoundingClientRect().top : document.documentElement.scrollHeight - scrollY;
      last = line;
      marks.push({ line, top, hidesNext: false });
    }
    return marks;
  }

  // Chromium keeps a layout box, with the rects of the open layout, for the content of a closed <details> and hides
  // it with content-visibility, so checkVisibility tells whether a block is shown.
  function isShown(element: Element): boolean {
    if (typeof element.checkVisibility === "function") return element.checkVisibility({ contentVisibilityAuto: true });
    return element.getClientRects().length > 0;
  }

  function topLine(): number {
    if (scrollY === 0) return 1;
    const all = marks();
    const at = all.findLastIndex((mark) => mark.top <= 0);
    const mark = all[at];
    if (mark === undefined) return 1;
    const next = all[at + 1];
    if (!next || mark.hidesNext) return mark.line;
    return Math.floor(mark.line + ((next.line - mark.line) * -mark.top) / (next.top - mark.top));
  }

  function scrollToLine(line: number): number {
    const all = marks();
    const at = all.findLastIndex((mark) => mark.line <= line);
    const mark = all[at];
    let y = 0;
    if (line > 1 && mark !== undefined) {
      const next = all[at + 1];
      const within =
        next && !mark.hidesNext ? ((line - mark.line) * (next.top - mark.top)) / (next.line - mark.line) : 0;
      y = Math.ceil(scrollY + mark.top + within);
    }
    scrollTo({ top: y, behavior: "instant" });
    return topLine();
  }

  function topMarkers(main: Element): Comment[] {
    const markers: Comment[] = [];
    for (const node of main.childNodes) {
      if (isComment(node) && lineOf(node.data) !== null) markers.push(node);
    }
    return markers;
  }

  function notesOf(after: Node | null, end: Node): Element | null {
    for (let node = end.previousSibling; node && node !== after; node = node.previousSibling) {
      if (isElement(node)) return node.localName === "section" && node.hasAttribute("data-footnotes") ? node : null;
    }
    return null;
  }

  function fragment(main: Element, html: string): DocumentFragment {
    const range = document.createRange();
    range.selectNodeContents(main);
    return range.createContextualFragment(html);
  }

  function removeUntil(start: ChildNode, stop: ChildNode): void {
    for (let node: ChildNode | null = start; node !== stop; ) {
      if (node === null) throw new RangeError("the stop node does not follow the start node");
      const next: ChildNode | null = node.nextSibling;
      node.remove();
      node = next;
    }
  }

  function patch(change: PatchCall): boolean {
    try {
      if (change.generation !== api.generation) return false;
      const main = document.querySelector("main");
      if (!main) return false;
      const markers = topMarkers(main);
      const { shownLines, firstBlock, removedBlocks, outlineHtml } = change;
      if (markers.length !== shownLines.length) return false;
      if (markers.some((marker, index) => marker.data !== ids.lineMarker + shownLines[index])) return false;
      const count = markers.length - 1;
      if (firstBlock < 0 || removedBlocks < 0 || firstBlock + removedBlocks > count) return false;
      const end = markers[count];
      if (end === undefined) return false;
      const notes = notesOf(markers[count - 1] ?? null, end);
      if ((notes !== null) !== change.shownHasNotes) return false;
      const entries = outlineHtml === null ? null : document.getElementById(ids.outline)?.querySelector("ul");
      if (outlineHtml !== null && !entries) return false;
      const blocksEnd = notes ?? end;
      const start = firstBlock < count ? markers[firstBlock] : blocksEnd;
      const stop = firstBlock + removedBlocks < count ? markers[firstBlock + removedBlocks] : blocksEnd;
      if (start === undefined || stop === undefined) return false;
      removeUntil(start, stop);
      main.insertBefore(fragment(main, change.blocksHtml), stop);
      if (change.notesHtml !== null) {
        removeUntil(notes ?? end, end);
        main.insertBefore(fragment(main, change.notesHtml), end);
      }
      if (entries && outlineHtml !== null) entries.innerHTML = outlineHtml;
      const after = topMarkers(main);
      if (after.length !== change.nextLines.length) return false;
      after.forEach((marker, index) => {
        marker.data = ids.lineMarker + change.nextLines[index];
      });
      api.generation = change.nextGeneration;
      return true;
    } catch {
      return false;
    }
  }

  return api;
}

const PAGE_IDS: PageIds = { outline: OUTLINE_ID, generationMeta: GENERATION_META, lineMarker: LINE_MARKER };

export const INSTALL = `void (${PAGE} ??= (${String(pageApi)})(${JSON.stringify(PAGE_IDS)}))`;

export const TOP_LINE = `${PAGE}.topLine()`;

export function scrollToLine(line: number): string {
  return `${PAGE}.scrollToLine(${line})`;
}

export const GENERATION = `${PAGE}.generation`;

export function generationMeta(generation: number): string {
  return `<meta name="${GENERATION_META}" content="${generation}">`;
}

export function setGeneration(generation: number): string {
  return `${PAGE}.generation = ${generation}`;
}

export function applyPatch(patch: Patch, generation: number, nextGeneration: number): string {
  const call: PatchCall = { ...patch, generation, nextGeneration };
  return `${PAGE}.patch(${JSON.stringify(call)})`;
}

export const MARKS = `${PAGE}.marks()`;
