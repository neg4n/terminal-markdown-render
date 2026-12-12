import type { Patch } from "./plan";

const PAGE = `globalThis[Symbol.for("terminal-markdown-render")]`;

// Chromium keeps a layout box, with the rects of the open layout, for the content of a closed <details> and hides it
// with content-visibility, so checkVisibility tells whether a block is shown.
export const INSTALL = `void (${PAGE} ??= (() => {
  const api = { generation: stamp(), marks, topLine, scrollToLine, patch };

  // The generation the app stamped in the head, or 0 for a page it did not stamp.
  function stamp() {
    const meta = document.head?.querySelector('meta[name="tmr.generation"]');
    return meta ? Number(meta.content) : 0;
  }

  function marks() {
    const main = document.querySelector("main");
    if (!main) return [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_COMMENT);
    const marks = [];
    let last = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const match = /^line:(\\d+)$/.exec(node.data);
      if (!match || Number(match[1]) <= last) continue;
      let next = node.nextElementSibling;
      for (let parent = node.parentElement; !next && parent && parent !== main; parent = parent.parentElement) {
        next = parent.nextElementSibling;
      }
      if (next && !isShown(next)) {
        if (marks.length > 0) marks[marks.length - 1][2] = true;
        continue;
      }
      const top = next ? next.getBoundingClientRect().top : document.documentElement.scrollHeight - scrollY;
      last = Number(match[1]);
      marks.push([last, top]);
    }
    return marks;
  }

  function isShown(element) {
    if (typeof element.checkVisibility === "function") return element.checkVisibility({ contentVisibilityAuto: true });
    return element.getClientRects().length > 0;
  }

  function topLine() {
    if (scrollY === 0) return 1;
    const all = marks();
    const at = all.findLastIndex(([, top]) => top <= 0);
    if (at < 0) return 1;
    const [line, top, hides] = all[at];
    const next = all[at + 1];
    if (!next || hides) return line;
    return Math.floor(line + ((next[0] - line) * -top) / (next[1] - top));
  }

  function scrollToLine(line) {
    const all = marks();
    const at = all.findLastIndex(([mark]) => mark <= line);
    let y = 0;
    if (line > 1 && at >= 0) {
      const [mark, top, hides] = all[at];
      const next = all[at + 1];
      const within = next && !hides ? ((line - mark) * (next[1] - top)) / (next[0] - mark) : 0;
      y = Math.ceil(scrollY + top + within);
    }
    scrollTo({ top: y, behavior: "instant" });
    return topLine();
  }

  // The markers among main's children: one before each top-level block, and the end marker last.
  function topMarkers(main) {
    const markers = [];
    for (const node of main.childNodes) {
      if (node.nodeType === Node.COMMENT_NODE && /^line:\\d+$/.test(node.data)) markers.push(node);
    }
    return markers;
  }

  // The footnotes section, the last thing before the end marker, or null. Raw HTML cannot write its attribute.
  function notesOf(main, after, end) {
    for (let node = end.previousSibling; node && node !== after; node = node.previousSibling) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        return node.localName === "section" && node.hasAttribute("data-footnotes") ? node : null;
      }
    }
    return null;
  }

  // The nodes html makes as children of main, parsed as the page's own HTML was.
  function fragment(main, html) {
    const range = document.createRange();
    range.selectNodeContents(main);
    return range.createContextualFragment(html);
  }

  function removeUntil(start, stop) {
    for (let node = start; node !== stop; ) {
      const next = node.nextSibling;
      node.remove();
      node = next;
    }
  }

  function patch(change) {
    try {
      if (change.generation !== api.generation) return false;
      const main = document.querySelector("main");
      if (!main) return false;
      const markers = topMarkers(main);
      const { before } = change;
      if (markers.length !== before.length) return false;
      if (markers.some((marker, index) => marker.data !== "line:" + before[index])) return false;
      const count = markers.length - 1;
      if (change.from < 0 || change.remove < 0 || change.from + change.remove > count) return false;
      const end = markers[count];
      const notes = notesOf(main, markers[count - 1] ?? null, end);
      if ((notes !== null) !== change.notes) return false;
      const entries = change.outline === null ? null : document.getElementById("tmr.outline")?.querySelector("ul");
      if (change.outline !== null && !entries) return false;
      const blocksEnd = notes ?? end;
      const start = change.from < count ? markers[change.from] : blocksEnd;
      const stop = change.from + change.remove < count ? markers[change.from + change.remove] : blocksEnd;
      removeUntil(start, stop);
      main.insertBefore(fragment(main, change.html), stop);
      if (change.tail !== null) {
        removeUntil(notes ?? end, end);
        main.insertBefore(fragment(main, change.tail), end);
      }
      if (entries) entries.innerHTML = change.outline;
      const after = topMarkers(main);
      if (after.length !== change.lines.length) return false;
      after.forEach((marker, index) => {
        marker.data = "line:" + change.lines[index];
      });
      api.generation = change.next;
      return true;
    } catch {
      return false;
    }
  }

  return api;
})())`;

export const TOP_LINE = `${PAGE}.topLine()`;

export function scrollToLine(line: number): string {
  return `${PAGE}.scrollToLine(${line})`;
}

export const GENERATION = `${PAGE}.generation`;

export function generationMeta(generation: number): string {
  return `<meta name="tmr.generation" content="${generation}">`;
}

export function setGeneration(generation: number): string {
  return `${PAGE}.generation = ${generation}`;
}

export function applyPatch(patch: Patch, generation: number, next: number): string {
  return `${PAGE}.patch(${JSON.stringify({ ...patch, generation, next })})`;
}

export const MARKS = `${PAGE}.marks()`;
