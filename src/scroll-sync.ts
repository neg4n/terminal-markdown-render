import { Coalesced, newest } from "./coalesce";
import type { PageCalls } from "./page-calls";
import type { Position, Shown, SyncServer } from "./sync";

const SYNC_EVERY_MS = 50;
const SYNC_SETTLE_MS = 150;

export class ScrollSync {
  readonly #page: PageCalls;
  readonly #editors: SyncServer;
  readonly #file: () => string | null;
  #synced = "";
  #editorLine: number | null = null;
  #restoreLine: number | null = null;
  #syncSoon: NodeJS.Timeout | undefined;
  #syncSettled: NodeJS.Timeout | undefined;
  #closed = false;
  readonly #scrolls = new Coalesced<number>((line) => this.#scrollTo(line), newest);

  constructor(page: PageCalls, editors: SyncServer, file: () => string | null) {
    this.#page = page;
    this.#editors = editors;
    this.#file = file;
  }

  connected(reply: (message: Shown) => void): void {
    const shown = this.#file();
    if (shown) reply({ file: shown });
  }

  editorMoved({ file, line }: Position): void {
    if (file !== this.#file()) return;
    this.#editorLine = line;
    this.#scrolls.request(line);
  }

  // Syncs at most every SYNC_EVERY_MS while input keeps coming, and again SYNC_SETTLE_MS after it stops, until
  // the position stops changing, so editors get where smooth scrolling comes to rest. Only input in the pane
  // syncs, so a scroll an editor asked for never goes back to the editors.
  userScrolled(): void {
    if (this.#closed) return;
    this.#syncSoon ??= setTimeout(() => {
      this.#syncSoon = undefined;
      void this.#sendTopLine();
    }, SYNC_EVERY_MS);
    this.#settle();
  }

  opened(real: string): void {
    // A document opens at its top, so a click or key press that scrolls nothing sends nothing.
    this.#synced = `1:${real}`;
    this.#editorLine = null;
    this.#restoreLine = null;
    this.#scrolls.forget();
    this.#editors.send({ file: real });
  }

  retargeted(real: string): void {
    this.#editorLine = null;
    this.#editors.send({ file: real });
  }

  rememberTop(): Promise<void> | undefined {
    if (this.#editorLine !== null) return undefined;
    return this.#page.topLine().then((line) => {
      this.#restoreLine = line ?? this.#restoreLine;
    });
  }

  restore(): void {
    const line = this.#editorLine ?? this.#restoreLine;
    this.#restoreLine = null;
    // With no line to go to, the page is where Chromium put it, such as the offset it restores on Ctrl+O.
    if (line === null) void this.#sendTopLine();
    else this.#scrolls.request(line);
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#syncSoon);
    clearTimeout(this.#syncSettled);
    this.#scrolls.forget();
  }

  #settle(): void {
    if (this.#closed) return;
    clearTimeout(this.#syncSettled);
    this.#syncSettled = setTimeout(async () => {
      if (await this.#sendTopLine()) this.#settle();
    }, SYNC_SETTLE_MS);
  }

  async #sendTopLine(): Promise<boolean> {
    const shown = this.#file();
    if (!shown || !this.#editors.hasClients()) return false;
    const line = await this.#page.topLine();
    if (line === null) return false;
    const synced = `${line}:${shown}`;
    if (synced === this.#synced) return false;
    this.#synced = synced;
    this.#editorLine = null;
    this.#editors.send({ file: shown, line });
    return true;
  }

  async #scrollTo(line: number): Promise<void> {
    const shown = this.#file();
    if (!shown) return;
    const top = await this.#page.scrollToLine(line);
    if (top !== null && shown === this.#file()) this.#synced = `${top}:${shown}`;
  }
}
