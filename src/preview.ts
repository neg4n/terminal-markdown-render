import { Coalesced } from "./coalesce";
import type { LocalFiles } from "./local-files";
import { noticePage, renderFailure } from "./notice";
import type { Notice } from "./notice";
import type { PageCalls } from "./page-calls";
import { PageRenders } from "./page-renders";
import type { Purpose, Rendered } from "./page-renders";
import { TRAIL_CLASS } from "./page-ids";
import { joinParts } from "./page-parts";
import type { PageParts } from "./page-parts";
import { generationMeta } from "./page-script";
import { changesNothing, planUpdate } from "./plan";
import type { Unpatchable } from "./plan";
import type { PageColors, RenderParts } from "./render";
import type { ScrollSync } from "./scroll-sync";
import { ServedAnswers } from "./served";
import { FileWatch, readSource } from "./watched-file";
import type { FileStat, Retargeted } from "./watched-file";

interface ShownPage {
  readonly file: string;
  readonly generation: number;
  readonly parts: PageParts;
  readonly source: string;
  readonly controller: AbortController;
}

type Update = "save" | "follow-up";

function moreUrgent(waiting: Update, next: Update): Update {
  return waiting === "save" || next === "save" ? "save" : "follow-up";
}

type ReloadReason =
  | Unpatchable
  | "no known page is on screen"
  | "the page on screen shows another file"
  | "the file cannot be shown"
  | "the render was stopped by a newer one"
  | "the page did not take the patch"
  | "the update failed";

type ReloadCause = { after: Update; because: ReloadReason } | { after: "colours" };

interface Answer {
  stat: FileStat;
  page: Rendered | null;
}

type Reading =
  | { kind: "page"; page: Rendered; stat: FileStat }
  | { kind: "notice"; notice: Notice; stat: FileStat }
  | { kind: "stopped" };

export type Served = { kind: "page"; status: number; html: string } | { kind: "stopped" };

export interface PreviewOptions {
  page: PageCalls;
  render: RenderParts;
  files: LocalFiles;
  scroll: ScrollSync;
  colors(): PageColors;
  // Whether the history holds a document other than file.
  hasTrail(file: string): boolean;
  onOpened(file: string): void;
}

export class Preview {
  readonly #page: PageCalls;
  readonly #files: LocalFiles;
  readonly #scroll: ScrollSync;
  readonly #colors: () => PageColors;
  readonly #hasTrail: (file: string) => boolean;
  readonly #onOpened: (file: string) => void;
  readonly #renders: PageRenders;
  readonly #served = new ServedAnswers<Answer>();
  readonly #file: FileWatch;
  readonly #updates = new Coalesced<Update>((update) => this.#run(update), moreUrgent);

  #screen: ShownPage | null = null;
  #visits = 0;
  #generations = 0;
  #saveOwedToLoad = false;
  #reloadingForSaveOf: string | null = null;
  #closed = false;

  constructor(options: PreviewOptions) {
    this.#page = options.page;
    this.#files = options.files;
    this.#scroll = options.scroll;
    this.#colors = options.colors;
    this.#hasTrail = options.hasTrail;
    this.#onOpened = options.onOpened;
    this.#renders = new PageRenders(options.render, options.colors);
    this.#file = new FileWatch(() => this.#updates.request("save"));
  }

  get file(): string | null {
    return this.#file.path;
  }

  get realFile(): string | null {
    return this.#file.real;
  }

  async serve(target: string): Promise<Served> {
    if (this.#closed) return { kind: "stopped" };
    const visit = this.#visits;
    const reading = await this.#read(target, target === this.#reloadingForSaveOf ? "saved page" : "first page");
    switch (reading.kind) {
      case "page": {
        const generation = ++this.#generations;
        this.#served.remember(target, generation, { page: reading.page, stat: reading.stat }, visit);
        return { kind: "page", status: 200, html: this.#withTrail(target, stamped(joinParts(reading.page.parts), generation)) };
      }
      case "notice": {
        const generation = ++this.#generations;
        this.#served.remember(target, generation, { page: null, stat: reading.stat }, visit);
        const { status, reason } = reading.notice;
        return { kind: "page", status, html: stamped(noticePage(target, reason, this.#colors()), generation) };
      }
      case "stopped":
        return { kind: "stopped" };
    }
  }

  // The tabs arrive once the page has loaded. Room made for them only then would push a heading the page opened at
  // under the header.
  #withTrail(target: string, html: string): string {
    return this.#hasTrail(target) ? html.replace("<html>", `<html class="${TRAIL_CLASS}">`) : html;
  }

  leaving(): void {
    this.#put(null);
    this.#visits += 1;
  }

  wentTo(url: string): void {
    if (this.#closed) return;
    const target = this.#files.markdownAt(url);
    if (target === null) return;
    const followed = this.#file.follow(target);
    if (followed.kind !== "opened") return this.#retargeted(followed);
    this.#onOpened(target);
    this.#scroll.opened(followed.real);
  }

  parsed(url: string): void {
    if (this.#closed) return;
    this.#reloadingForSaveOf = null;
    this.wentTo(url);
    this.#identify(url);
  }

  loaded(): void {
    if (this.#closed) return;
    this.#scroll.restore();
  }

  // WebKit brought a document back from its page cache without asking for it, so it shows the file as it was when the
  // user left. It is served again, with a fresh generation; WebKit keeps the scroll offset across the reload.
  restored(): void {
    if (this.#closed) return;
    this.leaving();
    this.#page.reload();
  }

  coloursChanged(): void {
    if (this.#closed) return;
    void this.#reload({ after: "colours" });
  }

  // A render, read or page call that finishes after this finds no page on screen and a new visit, so it shows nothing.
  close(): void {
    this.#closed = true;
    this.leaving();
    this.#updates.forget();
    this.#renders.stopAll();
    this.#file.close();
  }

  #put(next: ShownPage | null): void {
    const shown = this.#screen;
    if (shown !== null && shown.controller !== next?.controller) shown.controller.abort();
    this.#screen = next;
  }

  #show(file: string, generation: number, { parts, source, later, controller }: Rendered): void {
    const shown: ShownPage = { file, generation, parts, source, controller };
    this.#put(shown);
    for (const pending of later) {
      pending.then(
        (cached) => {
          if (cached && this.#screen === shown) this.#updates.request("follow-up");
        },
        () => {},
      );
    }
  }

  #stale(shown: ShownPage): boolean {
    return this.#screen !== shown || this.#page.isParsing();
  }

  #retargeted(followed: Retargeted): void {
    if (followed.kind === "retargeted") this.#scroll.retargeted(followed.real);
  }

  #identify(url: string): void {
    const target = this.#files.markdownAt(url);
    const answers = this.#served.take(target);
    this.leaving();
    const visit = this.#visits;
    void this.#page.generation().then((generation) => {
      if (visit !== this.#visits) return;
      const owed = this.#saveOwedToLoad;
      this.#saveOwedToLoad = false;
      const answer = generation === null ? undefined : answers.stamped(generation);
      if (target === null || generation === null || answer === undefined) {
        if (owed) this.#updates.request("save");
        return;
      }
      this.#adopt(target, generation, answer);
    });
  }

  #adopt(target: string, generation: number, answer: Answer): void {
    if (answer.page !== null) this.#show(target, generation, answer.page);
    if (target === this.#file.path) this.#file.recheckSince(answer.stat);
  }

  async #run(update: Update): Promise<void> {
    if (this.#closed) return;
    const failed = (): Promise<void> => this.#reload({ after: update, because: "the update failed" });
    await (update === "save" ? this.#applySave() : this.#applyFollowUp()).catch(failed);
  }

  async #applySave(): Promise<void> {
    this.#retargeted(this.#file.retarget());
    if (this.#page.isParsing()) {
      this.#saveOwedToLoad = true;
      return;
    }
    const shown = this.#screen;
    if (shown === null) return this.#reload({ after: "save", because: "no known page is on screen" });
    if (shown.file !== this.#file.path) {
      return this.#reload({ after: "save", because: "the page on screen shows another file" });
    }
    shown.controller.abort();
    const reading = await this.#read(shown.file, "saved page");
    if (this.#stale(shown)) {
      this.#updates.request("save");
      return;
    }
    if (reading.kind === "notice") return this.#reload({ after: "save", because: "the file cannot be shown" });
    if (reading.kind === "stopped") {
      return this.#reload({ after: "save", because: "the render was stopped by a newer one" });
    }
    return this.#patch(shown, reading.page, "save");
  }

  async #applyFollowUp(): Promise<void> {
    const shown = this.#screen;
    if (shown === null) return;
    let rendered: Rendered;
    try {
      rendered = await this.#renders.again(shown);
    } catch (error) {
      if (shown.controller.signal.aborted) return;
      throw error;
    }
    if (this.#stale(shown) || this.#updates.superseded) return;
    return this.#patch(shown, rendered, "follow-up");
  }

  async #patch(shown: ShownPage, next: Rendered, update: Update): Promise<void> {
    const plan = planUpdate(shown.parts, next.parts);
    if (plan.kind === "reload") return this.#reload({ after: update, because: plan.because });
    if (changesNothing(plan.patch)) return this.#show(shown.file, shown.generation, next);
    const generation = ++this.#generations;
    const applied = await this.#page.patch(plan.patch, shown.generation, generation);
    if (this.#stale(shown)) {
      if (update === "save") this.#updates.request("save");
      return;
    }
    if (!applied) return this.#reload({ after: update, because: "the page did not take the patch" });
    this.#show(shown.file, generation, next);
  }

  async #reload(cause: ReloadCause): Promise<void> {
    this.leaving();
    this.#reloadingForSaveOf = cause.after === "save" ? this.#file.path : null;
    const remembering = this.#scroll.rememberTop();
    if (remembering) await remembering;
    this.#page.reload();
  }

  async #read(target: string, purpose: Purpose): Promise<Reading> {
    const read = await readSource(target);
    if (read.kind === "notice") return read;
    const job = this.#renders.of(target, read.source, purpose);
    try {
      return { kind: "page", page: await job.page, stat: read.stat };
    } catch (error) {
      if (job.controller.signal.aborted) return { kind: "stopped" };
      return { kind: "notice", notice: renderFailure(error), stat: read.stat };
    }
  }
}

function stamped(html: string, generation: number): string {
  return html.replace("<head>", () => `<head>${generationMeta(generation)}`);
}
