import fs from "node:fs";

import { nativeTheme, protocol } from "@zenbu-labs/pixel/electron";

import { likelyNeeds } from "./code-fences";
import { createDiagrams } from "./diagrams";
import type { Diagrams } from "./diagrams";
import { createHighlighter } from "./highlight";
import type { Highlighter } from "./highlight";
import { SCHEME } from "./local-files";
import { MAX_MARKDOWN_BYTES, servingProblem } from "./notice";
import type { ColorScheme } from "./scheme";
import { decodeSource } from "./source";

// The host part of a pane's URLs. Besides routing, it keeps panes apart where Chromium keys state by host, such as
// the page zoom pixel sets when a terminal moves to another display or the user presses ctrl and +.
export type PaneAuthority = string & { readonly __brand: "PaneAuthority" };

function isPaneAuthority(value: string): value is PaneAuthority {
  return /^(local|p[1-9][0-9]*)$/.test(value);
}

function authority(value: string): PaneAuthority {
  if (!isPaneAuthority(value)) throw new Error(`not a pane authority: ${value}`);
  return value;
}

export const LOCAL = authority("local");

export type ServePath = (pathname: string) => Response | Promise<Response>;

export interface Shared {
  readonly highlighter: Highlighter;
  readonly diagrams: Diagrams;
  readonly routes: PaneRoutes;
  readonly scheme: ProcessScheme;
  nextAuthority(): PaneAuthority;
  warmFor(file: string): void;
}

export function startShared(): Shared {
  const highlighter = createHighlighter();
  const diagrams = createDiagrams();
  const routes = new PaneRoutes();
  protocol.handle(SCHEME, routes.handle);
  let panes = 0;
  return {
    highlighter,
    diagrams,
    routes,
    scheme: new ProcessScheme((scheme) => {
      nativeTheme.themeSource = scheme;
    }),
    nextAuthority: () => authority(`p${++panes}`),
    // The hidden windows take most of a second to start.
    warmFor(file) {
      void startWindowsFor(file, highlighter, diagrams).catch(() => {});
    },
  };
}

async function startWindowsFor(target: string, highlighter: Highlighter, diagrams: Diagrams): Promise<void> {
  if (await servingProblem(target, MAX_MARKDOWN_BYTES)) return;
  const needs = likelyNeeds(decodeSource(await fs.promises.readFile(target)));
  if (needs.highlight) highlighter.start();
  if (needs.diagram) diagrams.start();
}

export class PaneRoutes {
  readonly #byAuthority = new Map<PaneAuthority, ServePath>();

  add(pane: PaneAuthority, serve: ServePath): () => void {
    if (this.#byAuthority.has(pane)) throw new Error(`${pane} is already routed`);
    this.#byAuthority.set(pane, serve);
    return () => this.#byAuthority.delete(pane);
  }

  // A URL names its pane by authority; a page can still name another live pane's authority by hand, and reaches the
  // files that pane serves, which are the files it could reach through its own.
  readonly handle = (request: Request): Response | Promise<Response> => {
    const { host, pathname } = new URL(request.url);
    const serve = isPaneAuthority(host) ? this.#byAuthority.get(host) : undefined;
    return serve === undefined ? new Response(null, { status: 404 }) : serve(pathname);
  };
}

// nativeTheme.themeSource is one value per process. It follows the pane that reported last, and when that pane
// closes, the latest report of those still open.
export class ProcessScheme {
  readonly #reports = new Map<PaneAuthority, ColorScheme>();
  readonly #apply: (scheme: ColorScheme) => void;

  constructor(apply: (scheme: ColorScheme) => void) {
    this.#apply = apply;
  }

  report(pane: PaneAuthority, scheme: ColorScheme): void {
    this.#reports.delete(pane);
    this.#reports.set(pane, scheme);
    this.#apply(scheme);
  }

  forget(pane: PaneAuthority): void {
    if (!this.#reports.delete(pane)) return;
    const latest = [...this.#reports.values()].at(-1);
    if (latest !== undefined) this.#apply(latest);
  }
}
