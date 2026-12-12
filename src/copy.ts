export const COPY_HOST = "copy";

export type CopyLink = { kind: "block"; block: number } | { kind: "malformed" };

export function copyHref(block: number): string {
  return `md://${COPY_HOST}/${block}`;
}

export function parseCopyLink(url: string): CopyLink | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "md:" || parsed.host !== COPY_HOST) return null;
  const block = /^\/([1-9]\d{0,8})$/.exec(parsed.pathname)?.[1];
  return block === undefined || parsed.search !== "" || parsed.hash !== ""
    ? { kind: "malformed" }
    : { kind: "block", block: Number(block) };
}
