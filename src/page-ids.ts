const PREFIX = "tmr.";

export function pageId(name: "outline" | "outline-filter" | "tabs" | "more" | `icon-${string}`): string {
  return `${PREFIX}${name}`;
}

export function isPageId(id: string): boolean {
  return id.startsWith(PREFIX);
}

export const OUTLINE_ID = pageId("outline");

export const OUTLINE_FILTER_ID = pageId("outline-filter");

export const TABS_ID = pageId("tabs");

export const MORE_ID = pageId("more");

// On <html> while the history holds more than one document, which is when the header shows its tabs.
export const TRAIL_CLASS = "trail";

// On the outline entry of the section at the top of the view. Chromium styles that entry with :target-current; WebKit
// has no such pseudo-class, so the native runtime's page script sets this class instead.
export const CURRENT_SECTION_CLASS = "target-current";
