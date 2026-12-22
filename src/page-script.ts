import { pageApi, type PageIds, type PatchCall } from "./page-api";
import { MORE_ID, OUTLINE_FILTER_ID, OUTLINE_ID, TABS_ID, TRAIL_CLASS } from "./page-ids";
import { LINE_MARKER } from "./page-parts";
import type { Patch } from "./plan";

const PAGE = `globalThis[Symbol.for("terminal-markdown-render")]`;
const GENERATION_META = "tmr.generation";

const PAGE_IDS: PageIds = {
  outline: OUTLINE_ID,
  tabs: TABS_ID,
  more: MORE_ID,
  outlineFilter: OUTLINE_FILTER_ID,
  trailClass: TRAIL_CLASS,
  generationMeta: GENERATION_META,
  lineMarker: LINE_MARKER,
};

export const INSTALL = `void (${PAGE} ??= (${String(pageApi)})(${JSON.stringify(PAGE_IDS)}))`;

export const TOP_LINE = `${PAGE}.topLine()`;

export function scrollToLine(line: number): string {
  return `${PAGE}.scrollToLine(${line})`;
}

export const GENERATION = `${PAGE}.generation`;

export const CLOSE_OUTLINE = `${PAGE}.closeOutline()`;

export function showTabs(html: string): string {
  return `${PAGE}.showTabs(${JSON.stringify(html)})`;
}

export const TYPING = `${PAGE}.typing()`;

export function generationMeta(generation: number): string {
  return `<meta name="${GENERATION_META}" content="${generation}">`;
}

export function setGeneration(generation: number): string {
  return `${PAGE}.generation = ${generation}`;
}

export function applyPatch(patch: Patch, generation: number, nextGeneration: number): string {
  const call: PatchCall = { ...patch, generation, nextGeneration };
  return `${PAGE}.patch(${JSON.stringify(call)})`;
}

export const MARKS = `${PAGE}.marks()`;
