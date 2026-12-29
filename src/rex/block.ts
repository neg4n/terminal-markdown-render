import type { RunningPreview, StartPreview } from "./preview-process";
import type { TerminalLink } from "./terminal-link";
import type { Answer, BlockId, Call, Ending, FilePath, Place, TerminalRequest, TerminalSize, ToRex } from "./wire";

// One block: which file it shows, in which terminal connection, through which app.

type BlockState =
  // No terminal connection.
  | { readonly kind: "idle"; readonly place: Place | null }
  | { readonly kind: "empty"; readonly link: TerminalLink }
  | { readonly kind: "showing"; readonly link: TerminalLink; readonly place: Place; readonly preview: RunningPreview }
  // The next file waits until the app of the last one has left the terminal, or their output would mix.
  | { readonly kind: "swapping"; readonly link: TerminalLink; readonly place: Place; readonly leaving: RunningPreview }
  | { readonly kind: "gone" };

export interface BlockMeans {
  connect(request: TerminalRequest, events: { onResize(size: TerminalSize): void; onLost(): void }): TerminalLink;
  readonly start: StartPreview;
  sameFile(a: FilePath, b: FilePath): boolean;
  send(message: ToRex): void;
}

export interface Block {
  terminalOpened(request: TerminalRequest): void;
  call(call: Call): Answer;
  canceled(stream: number): void;
  place(): Place | null;
  // Ends the terminal connection and the app. "keep" is for a plugin that stops while its block lives on. Resolves when
  // nothing of the block runs and Rex was told how each terminal connection ended.
  stop(how: "close" | "keep", killAfterMs?: number): Promise<void>;
}

const NO_FILE = "Open a Markdown file in this block.\r\n";
const DONE: Answer = { kind: "done" };

export function openBlock(id: BlockId, restored: Place | null, means: BlockMeans): Block {
  let state: BlockState = { kind: "idle", place: restored };
  let seq = 0;
  const links = new Set<TerminalLink>();
  const previews = new Set<RunningPreview>();

  const place = (): Place | null => ("place" in state ? state.place : null);
  const checkpoint = (): void => means.send({ kind: "checkpoint", block: id, seq: ++seq });

  function terminalOpened(request: TerminalRequest): void {
    if (state.kind === "gone") return;
    leave({ kind: "stopped" });
    const link = means.connect(request, {
      onResize(size) {
        if (state.kind === "showing" && state.link === link) state.preview.resize(size);
      },
      onLost() {
        if ("link" in state && state.link === link) leave({ kind: "lost" });
      },
    });
    links.add(link);
    void link.closed.then(() => links.delete(link));
    const at = place();
    if (at !== null) return show(link, at);
    state = { kind: "empty", link };
    link.say(NO_FILE);
  }

  function show(link: TerminalLink, at: Place): void {
    link.holdInput();
    const shows = (): boolean => state.kind === "showing" && state.preview === preview;
    const moved = (to: Place): void => {
      state = { kind: "showing", link, preview, place: to };
    };
    const preview = means.start(
      { at, size: link.size, terminalEnv: link.env },
      {
        terminal(stream) {
          if (shows()) link.attach(stream);
          else stream.resume();
        },
        shown(to) {
          if (!shows()) return;
          const before = place();
          moved(to);
          if (before?.file !== to.file) checkpoint();
        },
        scrolled(to) {
          if (!shows()) return;
          moved(to);
          means.send({ kind: "scrolled", block: id, seq: ++seq, place: to });
        },
      },
    );
    state = { kind: "showing", link, place: at, preview };
    previews.add(preview);
    void preview.exited.then((exit) => {
      previews.delete(preview);
      if (state.kind === "swapping" && state.leaving === preview) return show(link, state.place);
      // Rex closes a block whose terminal ended with "done", so q closes it.
      if (shows()) leave(exit.kind === "quit" ? { kind: "done" } : exit);
    });
  }

  function leave(ending: Ending): void {
    if (!("link" in state)) return;
    const { link } = state;
    if (state.kind === "showing") state.preview.stop();
    state = { kind: "idle", place: place() };
    link.finish(ending);
  }

  function open(file: FilePath): Answer {
    const at = place();
    if (at !== null && means.sameFile(at.file, file)) return DONE;
    const next: Place = { file, line: 1 };
    switch (state.kind) {
      case "gone":
        return DONE;
      case "idle":
      case "swapping":
        state = { ...state, place: next };
        break;
      case "empty":
        show(state.link, next);
        break;
      case "showing": {
        const { link, preview } = state;
        state = { kind: "swapping", link, place: next, leaving: preview };
        // What is typed now was meant for the page that leaves.
        link.dropInput();
        preview.stop();
        break;
      }
    }
    checkpoint();
    return DONE;
  }

  function scrollTo(line: number): Answer {
    if (!("place" in state) || state.place === null) {
      return { kind: "refused", code: "conflict", message: "no file is open" };
    }
    if (state.kind === "showing") state.preview.scrollTo(line);
    state = { ...state, place: { ...state.place, line } };
    return DONE;
  }

  return {
    terminalOpened,
    place,
    call(call) {
      switch (call.method) {
        case "open":
          return call.file === null ? { kind: "declined" } : open(call.file);
        case "scroll_to_line":
          return scrollTo(call.line);
        case "where":
          return { kind: "where", place: place() };
      }
    },
    // Any other stream has sent how it ended, or is about to.
    canceled(stream) {
      if ("link" in state && state.link.stream === stream) leave({ kind: "canceled" });
    },
    async stop(how, killAfterMs) {
      leave({ kind: "stopped" });
      if (how === "close") state = { kind: "gone" };
      for (const preview of previews) preview.stop(killAfterMs);
      await Promise.all([...[...previews].map((preview) => preview.exited), ...[...links].map((link) => link.closed)]);
    },
  };
}
