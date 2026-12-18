import type { Token, Tokens } from "marked";

import { fitsKatex } from "./math";
import { decodeInfoString } from "./sanitize";

export const PLAIN_LANGUAGES: ReadonlySet<string> = new Set(["text", "txt", "plain", "plaintext"]);
export const DIFF_LANGUAGES: ReadonlySet<string> = new Set(["diff", "patch"]);
export const MATH_LANGUAGE = "math";
export const MERMAID_LANGUAGE = "mermaid";

const FENCE_WITH_LANGUAGE = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t]))*[ \t]*(?:`{3,}|~{3,})[ \t]*(\S+)/gm;

export function likelyNeeds(source: string): { highlight: boolean; diagram: boolean } {
  let highlight = false;
  let diagram = false;
  for (const [, word = ""] of source.matchAll(FENCE_WITH_LANGUAGE)) {
    const language = word.toLowerCase();
    if (language.includes("&")) highlight = diagram = true;
    else if (language === MERMAID_LANGUAGE) diagram = true;
    else if (language !== MATH_LANGUAGE && !PLAIN_LANGUAGES.has(language) && !DIFF_LANGUAGES.has(language)) {
      highlight = true;
    }
    if (highlight && diagram) break;
  }
  return { highlight, diagram };
}

const FENCE_INFO = /^ {0,3}(?:`{3,}|~{3,})(.*)/;

// marked's `lang` has its backslash escapes removed already, which turns the literal `&` of `\&` into one that starts
// a character reference.
export function infoString(token: Tokens.Code): string {
  const fence = FENCE_INFO.exec(token.raw);
  return fence ? (fence[1] ?? "").trim() : (token.lang ?? "");
}

export function infoWord(token: Tokens.Code): string | undefined {
  return decodeInfoString(infoString(token)).match(/^\S+/)?.[0];
}

export function languageOf(token: Tokens.Code): string | undefined {
  return infoWord(token)?.toLowerCase();
}

export function isMathBlock(token: Token): boolean {
  return isCode(token) && languageOf(token) === MATH_LANGUAGE && fitsKatex(token.text);
}

export function isCode(token: Token): token is Tokens.Code {
  return token.type === "code";
}
