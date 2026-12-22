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
