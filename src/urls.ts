import type { Tokens } from "marked";

// GitHub removes links and image sources with these schemes.
const DROPPED_SCHEMES = new Set(["javascript", "vbscript", "data"]);

export function isDroppedUrl(href: string): boolean {
  return DROPPED_SCHEMES.has(schemeOf(href));
}

// GitHub shows a bare ftp:// URL as text. marked's extended autolinks are the links whose source is the URL itself.
export function isBareFtpLink({ href, raw, autolink }: Tokens.Link): boolean {
  return autolink === true && !raw.startsWith("<") && schemeOf(href) === "ftp";
}

// GitHub prefixes the ids it renders with `user-content-`, so READMEs link to either form; the ids here have no prefix.
export function inPageHref(href: string): string {
  return href.replace(/^#user-content-/, "#");
}

// The scheme a browser reads from the href as marked writes it into the attribute: the browser decodes character
// references, removes tabs and newlines, trims leading control characters and spaces, and ignores case. Only the
// references that can take part in a scheme are decoded: numeric ones and the named colon, tab and newline.
function schemeOf(href: string): string {
  const url = href
    .replace(/&#(?:[xX]([0-9a-fA-F]+)|(\d+));?/g, (_reference, hex: string | undefined, decimal: string | undefined) =>
      characterAt(hex === undefined ? Number(decimal) : Number.parseInt(hex, 16)),
    )
    .replace(/&(colon|Tab|NewLine);/g, (_reference, name: string) => NAMED_CHARACTERS[name] ?? "")
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\0-\x20]+/, "");
  return /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase() ?? "";
}

const NAMED_CHARACTERS: Record<string, string> = { colon: ":", Tab: "\t", NewLine: "\n" };

function characterAt(codePoint: number): string {
  return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : "�";
}
