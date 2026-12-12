import type { Tokens } from "marked";

const DROPPED_SCHEMES = new Set(["javascript", "vbscript", "data"]);

export function isDroppedUrl(href: string): boolean {
  return DROPPED_SCHEMES.has(schemeOf(href));
}

export function isBareFtpLink({ href, raw, autolink }: Tokens.Link): boolean {
  return autolink === true && !raw.startsWith("<") && schemeOf(href) === "ftp";
}

export function inPageHref(href: string): string {
  return href.replace(/^#user-content-/, "#");
}

function schemeOf(href: string): string {
  return schemeAtStart(trimLeadingControls(stripTabsAndNewlines(decodeCharacterReferences(href))));
}

function decodeCharacterReferences(value: string): string {
  return value
    .replace(/&#(?:[xX]([0-9a-fA-F]+)|(\d+));?/g, (_reference, hex: string | undefined, decimal: string | undefined) =>
      characterAt(hex === undefined ? Number(decimal) : Number.parseInt(hex, 16)),
    )
    .replace(/&(colon|Tab|NewLine);/g, (_reference, name: string) => NAMED_CHARACTERS[name] ?? "");
}

function stripTabsAndNewlines(url: string): string {
  return url.replace(/[\t\n\r]/g, "");
}

function trimLeadingControls(url: string): string {
  return url.replace(/^[\0-\x20]+/, "");
}

function schemeAtStart(url: string): string {
  return /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase() ?? "";
}

const NAMED_CHARACTERS: Record<string, string> = { colon: ":", Tab: "\t", NewLine: "\n" };

function characterAt(codePoint: number): string {
  return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : "�";
}
