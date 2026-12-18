import { SCHEME } from "./local-files";
import { decodePath } from "./paths";

export interface Stop {
  label: string;
  entry: number;
}

export interface Trail {
  older: readonly Stop[];
  current: string;
  newer: readonly Stop[];
}

interface Run {
  document: string;
  segments: readonly string[];
  depth: number;
  first: number;
  last: number;
}

// Entries of one document that differ only by #fragment are one stop. A stop behind the active entry targets its
// last entry and a stop ahead its first, the entry nearest to the active one.
export function trailOf(urls: readonly string[], active: number): Trail | null {
  const runs: Run[] = [];
  let at = -1;
  for (const [index, url] of urls.entries()) {
    const segments = segmentsOf(url);
    if (segments === null) continue;
    const document = withoutFragment(url);
    const previous = runs.at(-1);
    if (previous?.document === document) previous.last = index;
    else runs.push({ document, segments, depth: 1, first: index, last: index });
    if (index === active) at = runs.length - 1;
  }
  const here = runs[at];
  if (here === undefined) return null;
  lengthenSameLabels(runs);
  return {
    older: runs.slice(0, at).map((run) => ({ label: labelOf(run), entry: run.last })),
    current: labelOf(here),
    newer: runs.slice(at + 1).map((run) => ({ label: labelOf(run), entry: run.first })),
  };
}

function segmentsOf(url: string): string[] | null {
  if (!URL.canParse(url)) return null;
  const { protocol, pathname } = new URL(url);
  if (protocol !== `${SCHEME}:`) return null;
  const segments = decodePath(pathname)?.split("/").filter((segment) => segment !== "") ?? [];
  return segments.length === 0 ? null : segments;
}

function withoutFragment(url: string): string {
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
}

function labelOf({ segments, depth }: Run): string {
  return segments.slice(-depth).join("/");
}

// A label takes parent folders only while a stop of another document shows the same text.
function lengthenSameLabels(runs: readonly Run[]): void {
  for (let grew = true; grew; ) {
    grew = false;
    const byLabel = new Map<string, Run[]>();
    for (const run of runs) byLabel.set(labelOf(run), [...(byLabel.get(labelOf(run)) ?? []), run]);
    for (const same of byLabel.values()) {
      if (new Set(same.map(({ segments }) => segments.join("/"))).size < 2) continue;
      for (const run of same) {
        if (run.depth >= run.segments.length) continue;
        run.depth += 1;
        grew = true;
      }
    }
  }
}
