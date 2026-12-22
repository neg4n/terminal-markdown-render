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
  closeOutline(): void;
  showTabs(html: string): void;
  typing(): Promise<boolean>;
}

export interface PageIds {
  outline: string;
  tabs: string;
  more: string;
  outlineFilter: string;
  trailClass: string;
  generationMeta: string;
  lineMarker: string;
}

interface TabRoom {
  widths: readonly number[];
  gap: number;
  current: number;
  room: number;
  more: number;
}

export function pageApi(ids: PageIds): PageApi {
  const api: PageApi = { generation: stamp(), marks, topLine, scrollToLine, patch, closeOutline, showTabs, typing };
  let tabs: Element[] | null = null;
  let watching = false;
  document.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.id === ids.outlineFilter) filterOutline();
  });
  document.addEventListener(
    "beforetoggle",
    (event) => {
      if (!(event instanceof ToggleEvent) || event.newState !== "open") return;
      if (!(event.target instanceof Element) || event.target.id !== ids.outline) return;
      const field = document.getElementById(ids.outlineFilter);
      if (!(field instanceof HTMLInputElement) || field.value === "") return;
      field.value = "";
      filterOutline();
    },
    true,
  );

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
    const edge = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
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
      const top = (next ? next.getBoundingClientRect().top : document.documentElement.scrollHeight - scrollY) - edge;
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
      if (entries && outlineHtml !== null) {
        entries.innerHTML = outlineHtml;
        filterOutline();
      }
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

  function closeOutline(): void {
    document.getElementById(ids.outline)?.hidePopover();
  }

  function showTabs(html: string): void {
    const nav = document.getElementById(ids.tabs);
    const row = nav?.querySelector(":scope > ul");
    if (!nav || !row) return;
    tabs ??= [...row.children];
    const next = document.createElement("template");
    next.innerHTML = html;
    const same = next.innerHTML === tabs.map((tab) => tab.outerHTML).join("");
    if (same && watching) return;
    if (!same) tabs = [...next.content.children];
    document.documentElement.classList.toggle(ids.trailClass, tabs.length > 1);
    fitTabs();
    if (watching) return;
    watching = true;
    new ResizeObserver(() => fitTabs()).observe(nav);
  }

  // As GitHub's UnderlineNav: the tabs keep their order and those past the first that does not fit go to the More
  // menu, except the current tab, which takes the place of as many tabs before it as it needs.
  function overflowing({ widths, gap, current, room, more }: TabRoom): number[] {
    const span = (shown: readonly number[]): number =>
      shown.reduce((sum, index) => sum + (widths[index] ?? 0), 0) + gap * Math.max(0, shown.length - 1);
    const all = widths.map((_, index) => index);
    if (span(all) <= room) return [];
    const shown: number[] = [];
    for (const index of all) {
      if (span([...shown, index]) > room - more) break;
      shown.push(index);
    }
    if (!shown.includes(current)) {
      while (shown.length > 0 && span([...shown, current]) > room - more) shown.pop();
      shown.push(current);
    }
    return all.filter((index) => !shown.includes(index));
  }

  function fitTabs(): void {
    const items = tabs;
    const row = document.getElementById(ids.tabs)?.querySelector(":scope > ul");
    const menu = document.getElementById(ids.more);
    const list = menu?.querySelector("ul");
    const more = menu?.parentElement;
    if (!items || !row || !menu || !list || !more) return;
    list.replaceChildren();
    row.replaceChildren(...items);
    const rects = items.map((tab) => tab.getBoundingClientRect());
    const [first, second] = rects;
    const hidden = overflowing({
      widths: rects.map(({ width }) => width),
      gap: first && second ? second.left - first.right : 0,
      current: items.findIndex((tab) => tab.querySelector("[aria-current]")),
      room: row.getBoundingClientRect().width,
      more: more.getBoundingClientRect().width,
    });
    list.replaceChildren(...hidden.flatMap((index) => items[index] ?? []));
    if (hidden.length === 0) menu.hidePopover();
  }

  function filterOutline(): void {
    const field = document.getElementById(ids.outlineFilter);
    const query = field instanceof HTMLInputElement ? field.value.toLowerCase() : "";
    for (const entry of document.getElementById(ids.outline)?.querySelectorAll("li") ?? []) {
      entry.hidden = !(entry.textContent ?? "").toLowerCase().includes(query);
    }
  }

  // The host asks on the input that may move focus, such as the click that opens the outline and focuses its filter.
  // Answering after the next frame lets that click's handlers and the popover's autofocus run first.
  function typing(): Promise<boolean> {
    return new Promise((resolve) =>
      requestAnimationFrame(() => resolve(document.activeElement?.matches('input[type="text"], textarea') ?? false)),
    );
  }

  return api;
}
