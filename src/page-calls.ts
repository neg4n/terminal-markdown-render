import { copyHref } from "./page-links";
import { applyPatch, CLOSE_OUTLINE, GENERATION, INSTALL, scrollToLine, showTabs, TOP_LINE, TYPING } from "./page-script";
import type { Patch } from "./plan";

const CALL_MS = 500;
const PATCH_MS = 2000;
const COPIED_MS = 2000;

// The page view as PageCalls uses it: Electron's webContents in pane.ts, the native runtime's page view in the engine.
export interface PagePort {
  // Runs a script in the page and resolves with its value, a promise's value once it settles. Throws or rejects when
  // the view is gone.
  run(script: string): Promise<unknown>;
  // Throws when the view is gone.
  reload(): void;
  // Whether a navigation of the page view is still in flight.
  isLoading(): boolean;
  // A navigation to another document started, and the new document was parsed.
  onDocumentStarted(listener: () => void): void;
  onDocumentParsed(listener: () => void): void;
}

export class PageCalls {
  readonly #view: PagePort;
  #parsed = false;

  constructor(view: PagePort) {
    this.#view = view;
    view.onDocumentStarted(() => {
      this.#parsed = false;
    });
    view.onDocumentParsed(() => {
      this.#parsed = true;
    });
  }

  install(): void {
    void this.#ask(INSTALL, CALL_MS, () => null, null);
  }

  generation(): Promise<number | null> {
    return this.#ask(GENERATION, CALL_MS, numberAnswer, null);
  }

  topLine(): Promise<number | null> {
    return this.#ask(TOP_LINE, CALL_MS, numberAnswer, null);
  }

  scrollToLine(line: number): Promise<number | null> {
    return this.#ask(scrollToLine(line), CALL_MS, numberAnswer, null);
  }

  patch(patch: Patch, generation: number, nextGeneration: number): Promise<boolean> {
    return this.#ask(applyPatch(patch, generation, nextGeneration), PATCH_MS, (answered) => answered === true, false);
  }

  closeOutline(): void {
    void this.#ask(CLOSE_OUTLINE, CALL_MS, () => null, null);
  }

  showTabs(html: string): void {
    void this.#ask(showTabs(html), CALL_MS, () => null, null);
  }

  typing(): Promise<boolean> {
    return this.#ask(TYPING, CALL_MS, (answered) => answered === true, false);
  }

  copiedText(block: number): Promise<string | null> {
    const text = (answered: unknown): string | null => (typeof answered === "string" ? answered : null);
    return this.#ask(copyScript(copyHref(block)), CALL_MS, text, null);
  }

  isParsing(): boolean {
    return this.#view.isLoading() && !this.#parsed;
  }

  reload(): void {
    unlessDestroyed(() => this.#view.reload());
  }

  #ask<Answer>(script: string, ms: number, read: (answered: unknown) => Answer, unanswered: Answer): Promise<Answer> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(unanswered), ms);
      const answer = (value: Answer): void => {
        clearTimeout(timer);
        resolve(value);
      };
      const sent = unlessDestroyed(() => this.#view.run(script));
      if (sent === undefined) answer(unanswered);
      else sent.then((answered: unknown) => answer(read(answered)), () => answer(unanswered));
    });
  }
}

function numberAnswer(answered: unknown): number | null {
  return typeof answered === "number" ? answered : null;
}

function unlessDestroyed<Result>(call: () => Result): Result | undefined {
  try {
    return call();
  } catch {
    return undefined;
  }
}

function copyScript(href: string): string {
  return `(() => {
  const button = document.querySelector(${JSON.stringify(`a.copy[href="${href}"]`)});
  const pre = button?.previousElementSibling;
  if (!pre || pre.localName !== "pre") return null;
  button.classList.add("copied");
  clearTimeout(button.copiedTimer);
  button.copiedTimer = setTimeout(() => button.classList.remove("copied"), ${COPIED_MS});
  return pre.textContent.replace(/\\n$/, "");
})()`;
}
