// What the page view of the native runtime adds to pageApi. Like pageApi it is stringified into the page script
// (native/gen/page.js, built from page-js.ts), so it refers to nothing outside its own body.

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
}

export interface Scrolled extends Layout {
  // No scroller but the root moved, so a frame taken at (sx, sy) shows the scroll.
  scroll: boolean;
}

export interface Dirt extends Layout {
  t: "dirt";
  kind: "scroll" | "hover" | "change";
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

export function pageNative(ids: PageNativeIds): PageNative {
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
    return { sx: at.x, sy: at.y, pin, ...float, max: root.scrollHeight - innerHeight, pop: document.querySelector(":popover-open") !== null };
  }

  // ---------------------------------------------------------------------------------------------- dirt
  // Whatever may have changed what the page shows. Many events in one task send one message, whose kind is the widest
  // change among them: "scroll" when the root scroller moving is all (a frame already taken at that offset shows it),
  // "hover" when what the pointer is over changed too (rows on screen), "change" for anything else.
  let dirtQueued = false;
  let kind: Dirt["kind"] = "scroll";
  const HOVER_EVENTS = new Set(["mouseover", "mouseout", "transitionrun", "transitionstart", "transitionend", "transitioncancel", "animationstart", "animationiteration", "animationend", "animationcancel"]);
  function dirty(event?: Event): void {
    const rootScroll = event?.type === "scroll" && (event.target === document || event.target === document.scrollingElement);
    if (rootScroll && nothingNew()) return;
    const hover = event !== undefined && HOVER_EVENTS.has(event.type);
    if (!rootScroll) kind = hover && kind !== "change" ? "hover" : "change";
    if (dirtQueued) return;
    dirtQueued = true;
    queueMicrotask(() => {
      dirtQueued = false;
      const said = kind;
      kind = "scroll";
      // A focused field that a change hides loses the focus without a focusout event.
      sayTyping();
      post({ t: "dirt", kind: said, ...layout() });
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
    if (!records.every(unseen)) dirty();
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
    for (let element = document.elementFromPoint(x, y); element && (left !== 0 || top !== 0); element = parentOf(element)) {
      if (element === root || element === document.body) break;
      // A scroller that can move takes the whole delta of that axis, as a browser latches a gesture to one scroller.
      const byX = canMove(element, "x", left) ? left : 0;
      const byY = canMove(element, "y", top) ? top : 0;
      if (byX !== 0 || byY !== 0) {
        element.scrollBy({ left: byX, top: byY, behavior: "instant" });
        nested = true;
      }
      left = byX !== 0 || stopsChaining(element, "x") ? 0 : left;
      top = byY !== 0 || stopsChaining(element, "y") ? 0 : top;
    }
    if (left !== 0 || top !== 0) scrollBy({ left, top, behavior: "instant" });
    return { ...layout(), scroll: !nested };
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
