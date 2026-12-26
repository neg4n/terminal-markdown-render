import { nativeTheme, protocol } from "@zenbu-labs/pixel/electron";

import { authority, isPaneAuthority } from "./authority";
import type { PaneAuthority } from "./authority";
import { createDiagrams } from "./diagrams";
import { DIAGRAM_WINDOW, LEXER_WINDOW } from "./electron-windows";
import type { Diagrams } from "./diagrams";
import { createHighlighter } from "./highlight";
import type { Highlighter } from "./highlight";
import { SCHEME } from "./local-files";
import type { ColorScheme } from "./scheme";
import { startWindowsFor } from "./warm";

export { LOCAL } from "./authority";
export type { PaneAuthority } from "./authority";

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
  const highlighter = createHighlighter(LEXER_WINDOW);
  const diagrams = createDiagrams(DIAGRAM_WINDOW);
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
    warmFor(file) {
      void startWindowsFor(file, highlighter, diagrams).catch(() => {});
    },
  };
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
