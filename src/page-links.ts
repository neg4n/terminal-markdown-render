const COPY_HOST = "copy";
const HISTORY_HOST = "history";

export type PageLink = { kind: "copy"; block: number } | { kind: "travel"; entry: number } | { kind: "malformed" };

export function copyHref(block: number): string {
  return `md://${COPY_HOST}/${block}`;
}

export function historyHref(entry: number): string {
  return `md://${HISTORY_HOST}/${entry}`;
}

// The page's own command links. One that names nothing is still a command, so it is never navigated to.
export function parsePageLink(url: string): PageLink | null {
  if (!URL.canParse(url)) return null;
  const { protocol, host, pathname, search, hash } = new URL(url);
  if (protocol !== "md:" || (host !== COPY_HOST && host !== HISTORY_HOST)) return null;
  const digits = /^\/(0|[1-9]\d{0,8})$/.exec(pathname)?.[1];
  if (digits === undefined || search !== "" || hash !== "") return { kind: "malformed" };
  const number = Number(digits);
  if (host === HISTORY_HOST) return { kind: "travel", entry: number };
  return number === 0 ? { kind: "malformed" } : { kind: "copy", block: number };
}
