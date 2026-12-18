import path from "node:path";

import type { PageParts } from "./page-parts";
import type { PageColors, RenderParts, Waits } from "./render";

export interface Rendered {
  parts: PageParts;
  source: string;
  later: Promise<boolean>[];
  controller: AbortController;
}

export type Purpose = "first page" | "saved page";

type Pass = Purpose | "follow-up" | "complete page";

const WAITS: Record<Pass, Waits> = {
  "first page": { highlightMs: 30, diagramMs: 30 },
  "saved page": { highlightMs: 30, diagramMs: Infinity },
  "follow-up": { highlightMs: 30, diagramMs: 30 },
  "complete page": { highlightMs: Infinity, diagramMs: Infinity },
};

export interface RenderJob {
  readonly page: Promise<Rendered>;
  readonly controller: AbortController;
}

interface Job extends RenderJob {
  source: string;
  colorsKey: string;
  purpose: Purpose;
}

type Decision =
  | { kind: "share it"; job: Job }
  | { kind: "render beside it" }
  | { kind: "replace it"; job: Job | undefined };

function decide(inFlight: Job | undefined, source: string, colorsKey: string, purpose: Purpose): Decision {
  if (inFlight === undefined || inFlight.source !== source || inFlight.colorsKey !== colorsKey) {
    return { kind: "replace it", job: inFlight };
  }
  return inFlight.purpose === "saved page" || purpose === "first page"
    ? { kind: "share it", job: inFlight }
    : { kind: "render beside it" };
}

export class PageRenders {
  readonly #render: RenderParts;
  readonly #colors: () => PageColors;
  readonly #inFlight = new Map<string, Job>();

  constructor(render: RenderParts, colors: () => PageColors) {
    this.#render = render;
    this.#colors = colors;
  }

  of(target: string, source: string, purpose: Purpose): RenderJob {
    const colors = this.#colors();
    const colorsKey = JSON.stringify(colors);
    const decision = decide(this.#inFlight.get(target), source, colorsKey, purpose);
    if (decision.kind === "share it") return decision.job;
    if (decision.kind === "replace it") decision.job?.controller.abort();
    const controller = new AbortController();
    const job: Job = {
      source,
      colorsKey,
      purpose,
      controller,
      page: this.#showable(target, source, colors, purpose, controller),
    };
    this.#inFlight.set(target, job);
    const forget = (): void => {
      if (this.#inFlight.get(target) === job) this.#inFlight.delete(target);
    };
    job.page.then(forget, forget);
    return job;
  }

  stopAll(): void {
    for (const job of this.#inFlight.values()) job.controller.abort();
  }

  async again(shown: { file: string; source: string; controller: AbortController }): Promise<Rendered> {
    const { file, source, controller } = shown;
    const { later, ...parts } = await this.#render(source, path.basename(file), this.#colors(), {
      signal: controller.signal,
      waits: WAITS["follow-up"],
    });
    return { parts, source, later, controller };
  }

  async #showable(
    target: string,
    source: string,
    colors: PageColors,
    purpose: Purpose,
    controller: AbortController,
  ): Promise<Rendered> {
    const title = path.basename(target);
    const signal = controller.signal;
    const quick = await this.#render(source, title, colors, { signal, waits: WAITS[purpose] });
    const complete = quick.kind === "patchable" || quick.later.length === 0;
    const { later, ...parts } = complete
      ? quick
      : await this.#render(source, title, colors, { signal, waits: WAITS["complete page"] });
    return { parts, source, later, controller };
  }
}
