// The copy button of the Nth code block of a page, counted from 1 in document order, links to md://copy/N. The page
// cannot run scripts, so the app intercepts that navigation and copies the block itself.
export const COPY_HOST = "copy";

export type CopyLink = { kind: "block"; block: number } | { kind: "malformed" };

export function copyHref(block: number): string {
  return `md://${COPY_HOST}/${block}`;
}

// The copy link url is, or null when it is not one. Any md: URL on the copy host is a copy link, so the app never
// navigates to one even when it names no block.
export function parseCopyLink(url: string): CopyLink | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "md:" || parsed.host !== COPY_HOST) return null;
  const block = /^\/([1-9]\d{0,8})$/.exec(parsed.pathname)?.[1];
  return block === undefined || parsed.search !== "" || parsed.hash !== ""
    ? { kind: "malformed" }
    : { kind: "block", block: Number(block) };
}
