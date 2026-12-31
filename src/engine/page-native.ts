// What the page view of the native runtime adds to pageApi. Like pageApi it is stringified into the page script
// (packages/tmdr-native/gen/page.js, built from page-js.ts), so it refers to nothing outside its own body.

import type { Film } from "./film";

export interface PageNativeIds {
  // The outline popover, whose links name the sections.
  outline: string;
  // The class that marks the outline entry of the section at the top, where :target-current does not exist.
  currentClass: string;
  // The message handler of the page script's world.
  handler: string;
  // A selector for the header that stays at the top of the view.
  header: string;
}

export interface Layout {
  // The root scroller's offset, in CSS pixels.
  sx: number;
  sy: number;
  // The bottom of the header pinned to the top of the view (0 when there is none), and the largest offset.
  pin: number;
  max: number;
  // The box of what floats below the header over the rows that scroll; all 0 when nothing does.
  fx: number;
  fy: number;
  fw: number;
  fh: number;
  // A popover is open.
  pop: boolean;
  // The rows of the document from the first to the last animated image on the screen (none when ay1 <= ay0), the
  // shortest time a frame of one shows and the longest time one takes to go round, in milliseconds.
  ay0: number;
  ay1: number;
  every: number;
  loop: number;
}

// The rows of the view that may look different now, in CSS pixels from its top; they can lie past its edges. None when
// y1 <= y0.
export interface Rows {
  y0: number;
  y1: number;
}

export interface Scrolled extends Layout, Rows {
  // No scroller but the root moved, so a frame taken at (sx, sy) shows the scroll. Otherwise the rows of the scrollers
  // that did.
  scroll: boolean;
}

export interface Dirt extends Layout, Rows {
  t: "dirt";
  // "scroll": the root scroller moved. "rows": something changed, in the rows given and nowhere else. "change":
  // anything may have.
  kind: "scroll" | "rows" | "change";
}

export type Cursor = "pointer" | "text" | "default";

export interface PageNative {
  // Scrolls what a wheel at (x, y) would scroll: the nearest scroller under the point that can move that way, then its
  // ancestors, then the root. Returns the root's offset afterwards.
  wheel(x: number, y: number, dx: number, dy: number): Scrolled;
  // The cursor a browser would show over (x, y).
  pointer(x: number, y: number): Cursor;
  // The selected text, in a text field or in the page.
  selection(): string;
  // Moves the root scroller to y for a snapshot of rows off the screen, and back. In between the page still reports the
  // offset it had. Each answers the offset the snapshot sees, so the runtime can tell that nothing else moved it.
  peek(y: number): number;
  unpeek(): number;
}

// The page view's globals. Declared here, for this module only.
declare const webkit: { messageHandlers: Record<string, { postMessage(message: unknown): void } | undefined> };

export function pageNative(ids: PageNativeIds, filmOf: (bytes: Uint8Array) => Film | null): PageNative {
  const EDGE = 0.5;

  function post(message: { t: string } & Record<string, unknown>): void {
    try {
      webkit.messageHandlers[ids.handler]?.postMessage(message);
    } catch {
      // A page torn down mid-call has no handler left to tell.
    }
  }

  // ---------------------------------------------------------------------------------------------- typing
  // Whether a text field has the focus decides where q goes. The page says so whenever focus may have moved, and before
  // the dirt of the same change, so the runtime knows it by the time the frame that shows the field reaches the
  // terminal. Asking instead would race WebKit's queue of input events: an answer can come before a queued click has
  // focused the field, or before a hidden field has lost the focus. pageApi's typing() keeps the same test.
  let typingSaid: boolean | null = null;
  function sayTyping(): void {
    const typing = document.activeElement?.matches('input[type="text"], textarea') ?? false;
    if (typing === typingSaid) return;
    typingSaid = typing;
    post({ t: "typing", typing });
  }
  document.addEventListener("focusin", sayTyping, { capture: true, passive: true });
  // During focusout the focus has not settled on what comes next.
  document.addEventListener("focusout", () => queueMicrotask(sayTyping), { capture: true, passive: true });

  // ---------------------------------------------------------------------------------------------- menus and drags
  // The menu of a right click and the drag of a link or an image are the system's own on macOS. They wait for the real
  // mouse, and the runtime waits for them: the preview would stand still for good.
  for (const type of ["contextmenu", "dragstart"]) {
    document.addEventListener(type, (event) => event.preventDefault(), { capture: true });
  }

  // ---------------------------------------------------------------------------------------------- peeking
  // The offset to go back to while a peek is on, and the offset the runtime was last told. A scroll event at the offset
  // the runtime knows says nothing new: a wheel answer told it, or a peek went there and back.
  interface Offset {
    x: number;
    y: number;
  }
  let peeking: Offset | null = null;
  let said: Offset = { x: NaN, y: NaN };
  const nothingNew = (): boolean => peeking !== null || (scrollX === said.x && scrollY === said.y);

  function peek(y: number): number {
    peeking ??= { x: scrollX, y: scrollY };
    scrollTo({ left: peeking.x, top: y, behavior: "instant" });
    return scrollY;
  }

  function unpeek(): number {
    const seen = scrollY;
    if (peeking) scrollTo({ left: peeking.x, top: peeking.y, behavior: "instant" });
    peeking = null;
    return seen;
  }

  // ---------------------------------------------------------------------------------------------- animated images
  // WebKit plays an animated image and fires no event for it, so the runtime has to look at its rows again and again.
  // The image element does not say whether it is animated: its bytes do. They are read once, when the image is first on
  // the screen, and the images that turn out to be still are forgotten. An image of another site that does not allow
  // its bytes to be read counts as still.
  const images = new Map<HTMLImageElement, Film | "unread" | "reading">();
  for (const image of document.images) if (image.complete) images.set(image, "unread");
  // Before the listener that tells the runtime of the load, whose message looks at the images.
  document.addEventListener("load", ({ target }) => {
    if (target instanceof HTMLImageElement) images.set(target, "unread");
  }, { capture: true, passive: true });

  async function read(image: HTMLImageElement): Promise<void> {
    images.set(image, "reading");
    const src = image.currentSrc;
    let film: Film | null = null;
    try {
      const response = await fetch(src, { cache: "force-cache", credentials: "omit" });
      film = filmOf(new Uint8Array(await response.arrayBuffer()));
    } catch {
      // Not allowed, or gone since.
    }
    // Another picture took its place meanwhile: its own load event asked for a new look.
    if (images.get(image) !== "reading" || image.currentSrc !== src) return;
    if (!film) return void images.delete(image);
    images.set(image, film);
    // Nothing moved, which "scroll" allows: the layout is what is new.
    post({ t: "dirt", kind: "scroll", y0: 0, y1: 0, ...layout() });
  }

  function films(): Pick<Layout, "ay0" | "ay1" | "every" | "loop"> {
    const seen = { ay0: Infinity, ay1: -Infinity, every: Infinity, loop: 0 };
    const top = peeking?.y ?? scrollY;
    for (const [image, film] of images) {
      if (!image.isConnected) {
        images.delete(image);
        continue;
      }
      const box = image.getBoundingClientRect();
      const y0 = box.top + scrollY;
      const y1 = box.bottom + scrollY;
      if (box.width === 0 || y1 <= top || y0 >= top + innerHeight || box.right <= 0 || box.left >= innerWidth) continue;
      if (film === "unread") void read(image);
      if (typeof film === "string") continue;
      seen.ay0 = Math.min(seen.ay0, y0);
      seen.ay1 = Math.max(seen.ay1, y1);
      seen.every = Math.min(seen.every, film.every);
      seen.loop = Math.max(seen.loop, film.loop);
    }
    return seen.loop > 0 ? seen : { ay0: 0, ay1: 0, every: 0, loop: 0 };
  }

  // ---------------------------------------------------------------------------------------------- layout
  // What the runtime needs to move the frame itself on a scroll: the bottom of the header pinned to the top (rows that
  // do not scroll), the largest offset, and whether a popover is open over the page (then it does not).
  // What floats below the pinned header (the outline button while the header is hidden) is drawn over the rows that
  // scroll: its box, as fx, fy, fw, fh.
  function layout(): Layout {
    const at = peeking ?? { x: scrollX, y: scrollY };
    said = at;
    const header = document.querySelector(ids.header);
    const box = header?.getBoundingClientRect();
    const sticking = box !== undefined && box.top <= 0.5;
    const pin = sticking && box.height > 0 ? box.bottom : 0;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    if (sticking && header) {
      for (const element of header.querySelectorAll("*")) {
        const r = element.getBoundingClientRect();
        // An open popover is drawn like the page under it: its rows change, they do not float.
        if (r.width === 0 || r.height === 0 || r.bottom <= pin || element.closest(":popover-open")) continue;
        left = Math.min(left, r.left);
        top = Math.min(top, r.top);
        right = Math.max(right, r.right);
        bottom = Math.max(bottom, r.bottom);
      }
    }
    const float = right > left ? { fx: left, fy: top, fw: right - left, fh: bottom - top } : { fx: 0, fy: 0, fw: 0, fh: 0 };
    const root = document.scrollingElement ?? document.documentElement;
    return { sx: at.x, sy: at.y, pin, ...float, max: root.scrollHeight - innerHeight, pop: document.querySelector(":popover-open") !== null, ...films() };
  }

  // ---------------------------------------------------------------------------------------------- dirt
  // Whatever may have changed what the page shows. Many events in one task send one message, whose kind is the widest
  // change among them: "scroll" when the root scroller moving is all (a frame already taken at that offset shows it),
  // "rows" when the rows it may show in are known (what the pointer is over, a scroller inside the page, an open
  // popover), "change" for anything else.
  let dirtQueued = false;
  let kind: Dirt["kind"] = "scroll";
  let rows: Rows = { y0: 0, y1: 0 };
  function widen(more: Rows): void {
    if (more.y1 <= more.y0) return;
    rows = rows.y1 <= rows.y0 ? more : { y0: Math.min(rows.y0, more.y0), y1: Math.max(rows.y1, more.y1) };
  }
  // A focus ring, a shadow or the ink of a letter reaches a little past the box.
  // While a peek is on, boxes are measured where the page is, and said as if it were where it goes back to.
  function widenBy(element: Element): void {
    const box = element.getBoundingClientRect();
    const away = peeking ? scrollY - peeking.y : 0;
    if (box.width > 0 && box.height > 0) widen({ y0: Math.floor(box.top + away) - 4, y1: Math.ceil(box.bottom + away) + 4 });
  }

  // The rules that style something when the pointer is over an element: which elements, and which of their descendants
  // ("" is the element itself). Null when a selector uses :hover in a way this does not read.
  interface HoverRule {
    over: string;
    styled: string;
  }
  function hoverRules(): HoverRule[] | null {
    const found: HoverRule[] = [];
    const read = (rules: CSSRuleList): boolean => {
      for (const rule of rules) {
        if (rule instanceof CSSImportRule) return false;
        if (rule instanceof CSSStyleRule && rule.selectorText.includes(":hover")) {
          // Commas inside parentheses do not end a selector.
          for (const selector of rule.selectorText.split(/,(?![^(]*\))/)) {
            if (!selector.includes(":hover")) continue;
            const parts = /^([^()]*(?:\([^()]*\)[^()]*)*):hover([^\s>+~]*)(.*)$/.exec(selector.trim());
            const [, before = "", after = "", rest = ""] = parts ?? [];
            if (!parts || /:hover/.test(before + after + rest) || /^\s*[+~]/.test(rest)) return false;
            const plain = (text: string) => text.replace(/::[\w-]+(\([^)]*\))?/g, "");
            const pair = { over: plain(before + after) || "*", styled: plain(rest).trim() };
            // Throws for what is no selector on its own, such as the "ul >" of "ul > :hover".
            document.documentElement.matches(pair.over);
            if (pair.styled !== "") document.documentElement.querySelector(`:scope ${pair.styled}`);
            found.push(pair);
          }
        }
        // A nested rule names its parent with &, which means nothing on its own.
        if (rule instanceof CSSStyleRule && rule.cssRules?.length > 0) return false;
        if (!(rule instanceof CSSStyleRule) && "cssRules" in rule && !read(rule.cssRules as CSSRuleList)) return false;
      }
      return true;
    };
    try {
      return Array.from(document.styleSheets).every((sheet) => read(sheet.cssRules)) ? found : null;
    } catch {
      // A style sheet of another origin does not show its rules, or a selector cannot be read.
      return null;
    }
  }
  let hoverRead: { sheets: number; first: Node | null; rules: HoverRule[] | null } | null = null;
  function currentHoverRules(): HoverRule[] | null {
    const sheets = document.styleSheets.length;
    const first = document.styleSheets[0]?.ownerNode ?? null;
    if (hoverRead?.sheets !== sheets || hoverRead.first !== first) hoverRead = { sheets, first, rules: hoverRules() };
    return hoverRead.rules;
  }

  // The pointer went from one element to another: the rows of what the style sheet changes for the elements it left
  // and entered. Every row on the screen when that is not known.
  function hovered(from: Element | null, to: Element | null): void {
    const rules = currentHoverRules();
    if (!rules) return widen({ y0: 0, y1: innerHeight });
    const changed: Element[] = [];
    for (let element = from; element && !element.contains(to); element = element.parentElement) changed.push(element);
    for (let element = to; element && !element.contains(from); element = element.parentElement) changed.push(element);
    for (const element of changed) {
      for (const rule of rules) {
        if (!element.matches(rule.over)) continue;
        if (rule.styled === "") widenBy(element);
        else for (const styled of element.querySelectorAll(`:scope ${rule.styled}`)) widenBy(styled);
      }
    }
  }

  // Where the open popover was at the last message, as a change may shrink it.
  let popoverRows: Rows = { y0: 0, y1: 0 };
  function widenByPopover(popover: Element): void {
    widen(popoverRows);
    widenBy(popover);
  }
  function notePopover(): void {
    const box = document.querySelector(":popover-open")?.getBoundingClientRect();
    popoverRows = box ? { y0: Math.floor(box.top) - 4, y1: Math.ceil(box.bottom) + 4 } : { y0: 0, y1: 0 };
  }
  const popoverOf = (node: unknown): Element | null =>
    (node instanceof Element ? node : node instanceof Node ? node.parentElement : null)?.closest(":popover-open") ?? null;

  // Adds the rows an event may have changed. False when they are not known.
  function rowsOf(event: Event): boolean {
    const target = event.target;
    switch (event.type) {
      case "mouseover":
      case "mouseout": {
        const { relatedTarget } = event as MouseEvent;
        const other = relatedTarget instanceof Element ? relatedTarget : null;
        // The mouseover that follows a mouseout names the same two elements.
        if (event.type === "mouseover") hovered(other, target instanceof Element ? target : null);
        else if (!other) hovered(target instanceof Element ? target : null, null);
        return true;
      }
      case "transitionrun":
      case "transitionstart":
      case "transitionend":
      case "transitioncancel":
      case "animationstart":
      case "animationiteration":
      case "animationend":
      case "animationcancel":
        widen({ y0: 0, y1: innerHeight });
        return true;
      case "scroll":
        if (!(target instanceof Element)) return false;
        widenBy(target);
        return true;
      case "input":
      case "focusin":
      case "focusout":
      case "selectionchange": {
        const popover = popoverOf(event.type === "selectionchange" ? document.activeElement : target);
        if (popover) widenByPopover(popover);
        return popover !== null;
      }
      default:
        return false;
    }
  }

  function dirty(change?: Event | MutationRecord[]): void {
    const rootScroll = change instanceof Event && change.type === "scroll" && (change.target === document || change.target === document.scrollingElement);
    if (rootScroll && nothingNew()) return;
    if (!rootScroll && kind !== "change") {
      let known = false;
      if (change instanceof Event) known = rowsOf(change);
      else if (change) {
        const popover = popoverOf(change[0]?.target);
        known = popover !== null && change.every((record) => popover.contains(record.target) && record.target !== popover);
        if (popover && known) widenByPopover(popover);
      }
      kind = known ? "rows" : "change";
    }
    if (dirtQueued) return;
    dirtQueued = true;
    queueMicrotask(() => {
      dirtQueued = false;
      const changed = { kind, ...(kind === "rows" ? rows : { y0: 0, y1: 0 }) };
      kind = "scroll";
      rows = { y0: 0, y1: 0 };
      // A focused field that a change hides loses the focus without a focusout event.
      sayTyping();
      notePopover();
      post({ t: "dirt", ...changed, ...layout() });
    });
  }

  const DIRT_EVENTS = [
    "scroll",
    "mouseover",
    "mouseout",
    "focusin",
    "focusout",
    "input",
    "toggle",
    "load",
    "error",
    "selectionchange",
    "transitionrun",
    "transitionstart",
    "transitionend",
    "transitioncancel",
    "animationstart",
    "animationiteration",
    "animationend",
    "animationcancel",
    "hashchange",
  ];
  for (const type of DIRT_EVENTS) {
    // Capture: scroll, toggle, load and error do not bubble.
    document.addEventListener(type, dirty, { capture: true, passive: true });
  }
  addEventListener("hashchange", () => dirty(), { passive: true });
  // The outline marks the current section as the page scrolls; while it is closed that shows nowhere.
  const unseen = (record: MutationRecord): boolean => {
    if (record.type !== "attributes" || record.attributeName !== "class" || !(record.target instanceof Element)) return false;
    const outline = record.target.closest(`#${CSS.escape(ids.outline)}`);
    return outline !== null && !outline.matches(":popover-open");
  };
  new MutationObserver((records) => {
    const seen = records.filter((record) => !unseen(record));
    if (seen.length > 0) dirty(seen);
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  // WebKit restores an earlier document from its page cache without loading it, so this script does not run again.
  addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    typingSaid = null;
    sayTyping();
    post({ t: "restored", url: location.href });
  });

  // ---------------------------------------------------------------------------------------------- the current section
  // Chromium marks the outline entry of the section at the top with :target-current (scroll-target-group). Elsewhere
  // the entry gets ids.currentClass: the last section whose heading is at or above the top edge, or the first.
  if (!CSS.supports("selector(:target-current)")) {
    let shown: Element | null = null;
    let queued = false;
    const observed = new Set<Element>();
    const targets = new IntersectionObserver(() => mark());

    const targetOf = (link: Element): Element | null => {
      const href = link.getAttribute("href") ?? "";
      if (!href.startsWith("#")) return null;
      try {
        return document.getElementById(decodeURIComponent(href.slice(1)));
      } catch {
        return null;
      }
    };

    const current = (): Element | null => {
      const outline = document.getElementById(ids.outline);
      if (!outline) return null;
      const edge = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      let found: Element | null = null;
      let first: Element | null = null;
      for (const link of outline.querySelectorAll("a[href]")) {
        const target = targetOf(link);
        if (!target) continue;
        if (!observed.has(target)) {
          observed.add(target);
          targets.observe(target);
        }
        first ??= link;
        if (target.getBoundingClientRect().top <= edge + 1) found = link;
      }
      return found ?? first;
    };

    // The offset the mark was last made for.
    let markedAt = NaN;
    const mark = (): void => {
      queued = false;
      if (peeking) return markSoon();
      markedAt = scrollY;
      const next = current();
      if (next === shown) return;
      shown?.classList.remove(ids.currentClass);
      next?.classList.add(ids.currentClass);
      shown = next;
    };

    const markSoon = (): void => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(mark);
    };

    const scrolled = (): void => {
      if (!peeking && scrollY !== markedAt) markSoon();
    };
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    addEventListener("resize", markSoon, { passive: true });
    // A patch replaces headings: forget the ones that left, and look again.
    new MutationObserver(() => {
      for (const target of observed) {
        if (target.isConnected) continue;
        targets.unobserve(target);
        observed.delete(target);
      }
      markSoon();
    }).observe(document.body ?? document.documentElement, { subtree: true, childList: true });
    mark();
  }

  // ---------------------------------------------------------------------------------------------- wheel
  type Axis = "x" | "y";

  function scrollable(element: Element, axis: Axis): boolean {
    const style = getComputedStyle(element);
    const overflow = axis === "x" ? style.overflowX : style.overflowY;
    if (overflow !== "auto" && overflow !== "scroll") return false;
    return axis === "x" ? element.scrollWidth > element.clientWidth : element.scrollHeight > element.clientHeight;
  }

  function canMove(element: Element, axis: Axis, delta: number): boolean {
    if (delta === 0 || !scrollable(element, axis)) return false;
    const at = axis === "x" ? element.scrollLeft : element.scrollTop;
    const room =
      axis === "x" ? element.scrollWidth - element.clientWidth - at : element.scrollHeight - element.clientHeight - at;
    return delta < 0 ? at > EDGE : room > EDGE;
  }

  // overscroll-behavior other than auto keeps a scroller's leftover delta from its ancestors.
  function stopsChaining(element: Element, axis: Axis): boolean {
    const style = getComputedStyle(element);
    const behavior = axis === "x" ? style.overscrollBehaviorX : style.overscrollBehaviorY;
    return behavior !== "" && behavior !== "auto" && scrollable(element, axis);
  }

  function parentOf(element: Element): Element | null {
    if (element.parentElement) return element.parentElement;
    const root = element.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  }

  function wheel(x: number, y: number, dx: number, dy: number): Scrolled {
    const root = document.scrollingElement ?? document.documentElement;
    let left = dx;
    let top = dy;
    let nested = false;
    const moved: Rows = { y0: Infinity, y1: -Infinity };
    for (let element = document.elementFromPoint(x, y); element && (left !== 0 || top !== 0); element = parentOf(element)) {
      if (element === root || element === document.body) break;
      // A scroller that can move takes the whole delta of that axis, as a browser latches a gesture to one scroller.
      const byX = canMove(element, "x", left) ? left : 0;
      const byY = canMove(element, "y", top) ? top : 0;
      if (byX !== 0 || byY !== 0) {
        element.scrollBy({ left: byX, top: byY, behavior: "instant" });
        nested = true;
        const box = element.getBoundingClientRect();
        moved.y0 = Math.min(moved.y0, Math.floor(box.top));
        moved.y1 = Math.max(moved.y1, Math.ceil(box.bottom));
      }
      left = byX !== 0 || stopsChaining(element, "x") ? 0 : left;
      top = byY !== 0 || stopsChaining(element, "y") ? 0 : top;
    }
    if (left !== 0 || top !== 0) scrollBy({ left, top, behavior: "instant" });
    return { ...layout(), scroll: !nested, ...(nested ? moved : { y0: 0, y1: 0 }) };
  }

  // ---------------------------------------------------------------------------------------------- pointer
  const TEXT_FIELDS =
    'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type]), ' +
    'input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], ' +
    'input[type="password"], input[type="number"]';

  function overText(x: number, y: number): boolean {
    const range = document.caretRangeFromPoint(x, y);
    const node = range?.startContainer;
    if (!range || !node || node.nodeType !== Node.TEXT_NODE) return false;
    const length = node.textContent?.length ?? 0;
    const around = document.createRange();
    around.setStart(node, Math.max(0, range.startOffset - 1));
    around.setEnd(node, Math.min(length, range.startOffset + 1));
    for (const rect of around.getClientRects()) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
    }
    return false;
  }

  function pointer(x: number, y: number): Cursor {
    const element = document.elementFromPoint(x, y);
    if (!element) return "default";
    const style = getComputedStyle(element);
    if (style.cursor === "pointer") return "pointer";
    if (style.cursor === "text" || style.cursor === "vertical-text") return "text";
    if (style.cursor !== "auto") return "default";
    if (element.closest("a[href]")) return "pointer";
    if (element.closest(TEXT_FIELDS)) return "text";
    if (style.userSelect === "none" || style.webkitUserSelect === "none") return "default";
    return overText(x, y) ? "text" : "default";
  }

  // ---------------------------------------------------------------------------------------------- selection
  function selection(): string {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      const { selectionStart, selectionEnd, value } = active;
      if (selectionStart !== null && selectionEnd !== null && selectionEnd > selectionStart) {
        return value.slice(selectionStart, selectionEnd);
      }
    }
    return getSelection()?.toString() ?? "";
  }

  sayTyping();
  post({ t: "ready", url: location.href });
  return { wheel, pointer, selection, peek, unpeek };
}
