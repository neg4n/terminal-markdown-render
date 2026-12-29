import { PassThrough } from "node:stream";
import type { Duplex } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";

import { openBlock } from "../../src/rex/block";
import type { Block } from "../../src/rex/block";
import type { PreviewEvents, PreviewExit, PreviewSpec, RunningPreview } from "../../src/rex/preview-process";
import type { TerminalLink } from "../../src/rex/terminal-link";
import type { BlockId, Ending, FilePath, Place, TerminalSize, ToRex } from "../../src/rex/wire";

// The block with a link and an app that only record what they are told, so the test decides when anything happens.

const ID = "block:1" as BlockId;
const A = "/docs/a.md" as FilePath;
const B = "/docs/b.md" as FilePath;
const C = "/docs/c.md" as FilePath;
const SIZE: TerminalSize = { columns: 80, rows: 24, cellWidth: 8, cellHeight: 16 };
const at = (file: FilePath, line = 1): Place => ({ file, line });

interface FakeLink extends TerminalLink {
  size: TerminalSize;
  ending: Ending | null;
  input: "dropped" | "held" | Duplex;
  said: string;
  resized(size: TerminalSize): void;
  lose(): void;
}

interface FakePreview extends RunningPreview {
  readonly spec: PreviewSpec;
  readonly events: PreviewEvents;
  readonly lines: number[];
  readonly sizes: TerminalSize[];
  readonly stops: (number | undefined)[];
  exit(exit: PreviewExit): Promise<void>;
}

let sent: ToRex[];
let links: FakeLink[];
let previews: FakePreview[];
beforeEach(() => {
  sent = [];
  links = [];
  previews = [];
});

const QUIT: PreviewExit = { kind: "quit" };
const link = (index = -1): FakeLink => links.at(index)!;
const preview = (index = -1): FakePreview => previews.at(index)!;
const kinds = (): string[] => sent.map((message) => message.kind);

function block(place: Place | null): Block {
  return openBlock(ID, place, {
    connect(request, events) {
      let close = (): void => {};
      const made: FakeLink = {
        stream: request.stream,
        env: request.env,
        size: request.size,
        ending: null,
        input: "dropped",
        said: "",
        closed: new Promise((resolve) => (close = resolve)),
        holdInput: () => void (made.input = "held"),
        attach: (app) => void (made.input = app),
        dropInput: () => void (made.input = "dropped"),
        say: (text) => void (made.said += text),
        finish(ending) {
          made.ending ??= ending;
          close();
        },
        resized(size) {
          made.size = size;
          events.onResize(size);
        },
        lose() {
          made.finish({ kind: "lost" });
          events.onLost();
        },
      };
      links.push(made);
      return made;
    },
    start(spec, events) {
      let resolve = (_exit: PreviewExit): void => {};
      const made: FakePreview = {
        spec,
        events,
        lines: [],
        sizes: [],
        stops: [],
        scrollTo: (line) => void made.lines.push(line),
        resize: (size) => void made.sizes.push(size),
        stop: (killAfterMs) => void made.stops.push(killAfterMs),
        exited: new Promise((done) => (resolve = done)),
        async exit(exit) {
          resolve(exit);
          await made.exited;
          await Promise.resolve();
        },
      };
      previews.push(made);
      return made;
    },
    sameFile: (a, b) => a === b,
    send: (message) => void sent.push(message),
  });
}

const open = (target: Block, stream = 1): void =>
  target.terminalOpened({ block: ID, stream, token: new Uint8Array(16), size: SIZE, env: { TERM: "xterm-256color" } });

function idle(): Block {
  return block(at(A, 5));
}
function empty(): Block {
  const made = block(null);
  open(made);
  return made;
}
function showing(): Block {
  const made = block(at(A, 5));
  open(made);
  return made;
}
function swapping(): Block {
  const made = showing();
  made.call({ method: "open", file: B });
  sent = [];
  return made;
}

describe("a terminal connection opens", () => {
  it("shows the block's file at its line, in the terminal Rex described", () => {
    showing();
    expect(preview().spec).toEqual({ at: at(A, 5), size: SIZE, terminalEnv: { TERM: "xterm-256color" } });
    expect(link().input).toBe("held");
  });

  it("asks for a file when there is none", () => {
    empty();
    expect(link().said).toContain("Open a Markdown file");
    expect(previews).toHaveLength(0);
  });

  it("replaces an earlier one, which is told that it stopped", () => {
    for (const make of [empty, showing, swapping]) {
      const made = make();
      const [oldLink, oldPreview] = [link(), previews.at(-1)];
      const place = made.place();
      open(made, 2);
      expect(oldLink.ending).toEqual({ kind: "stopped" });
      expect(link()).not.toBe(oldLink);
      expect(link().ending).toBeNull();
      expect(made.place()).toEqual(place);
      if (oldPreview) expect(oldPreview.stops).toHaveLength(1);
      if (place) expect(preview().spec.at).toEqual(place);
    }
  });
});

describe("open", () => {
  it("declines what is not a file", () => {
    for (const make of [idle, empty, showing, swapping]) {
      const made = make();
      const place = made.place();
      expect(made.call({ method: "open", file: null })).toEqual({ kind: "declined" });
      expect(made.place()).toEqual(place);
    }
  });

  it("gives a block its first file before its terminal opens, as the file browser does", () => {
    const made = block(null);
    made.call({ method: "open", file: B });
    open(made);
    expect(preview().spec.at).toEqual(at(B));
    expect(kinds()).toEqual(["checkpoint"]);
  });

  it("keeps the file for later while no terminal is open", () => {
    const made = idle();
    expect(made.call({ method: "open", file: B })).toEqual({ kind: "done" });
    expect(made.place()).toEqual(at(B));
    expect(kinds()).toEqual(["checkpoint"]);
    expect(previews).toHaveLength(0);
  });

  it("shows the file in an empty block", () => {
    const made = empty();
    made.call({ method: "open", file: B });
    expect(preview().spec.at).toEqual(at(B));
    expect(kinds()).toEqual(["checkpoint"]);
  });

  it("starts the next app only when the last one has left the terminal", async () => {
    const made = showing();
    made.call({ method: "open", file: B });
    expect(made.place()).toEqual(at(B));
    expect(preview().stops).toHaveLength(1);
    expect(link().input).toBe("dropped");
    expect(previews).toHaveLength(1);
    await preview().exit(QUIT);
    expect(previews).toHaveLength(2);
    expect(preview().spec.at).toEqual(at(B));
    expect(link().input).toBe("held");
    expect(link().ending).toBeNull();
    expect(kinds()).toEqual(["checkpoint"]);
  });

  it("shows the next file after an app that crashed on its way out", async () => {
    swapping();
    await preview().exit({ kind: "failed", message: "boom" });
    expect(preview().spec.at).toEqual(at(B));
    expect(link().ending).toBeNull();
  });

  it("shows the newest of several, in the newest size", async () => {
    const made = swapping();
    made.call({ method: "open", file: C });
    made.call({ method: "scroll_to_line", line: 9 });
    const wide = { ...SIZE, columns: 120 };
    link().resized(wide);
    await preview().exit(QUIT);
    expect(previews).toHaveLength(2);
    expect(preview().spec).toMatchObject({ at: at(C, 9), size: wide });
  });

  it("does nothing for the file that is open", () => {
    const made = showing();
    expect(made.call({ method: "open", file: A })).toEqual({ kind: "done" });
    expect(made.place()).toEqual(at(A, 5));
    expect(preview().stops).toHaveLength(0);
    expect(sent).toEqual([]);
  });
});

describe("scroll_to_line and where", () => {
  it("scrolls the page", () => {
    const made = showing();
    expect(made.call({ method: "scroll_to_line", line: 40 })).toEqual({ kind: "done" });
    expect(preview().lines).toEqual([40]);
    expect(made.call({ method: "where" })).toEqual({ kind: "where", place: at(A, 40) });
  });

  it("keeps the line for later while no terminal is open", () => {
    const made = idle();
    made.call({ method: "scroll_to_line", line: 40 });
    open(made);
    expect(preview().spec.at).toEqual(at(A, 40));
  });

  it("needs a file", () => {
    for (const made of [block(null), empty()]) {
      expect(made.call({ method: "scroll_to_line", line: 2 })).toMatchObject({ kind: "refused", code: "conflict" });
      expect(made.call({ method: "where" })).toEqual({ kind: "where", place: null });
    }
  });
});

describe("the app", () => {
  it("gets the terminal, and its sizes", () => {
    showing();
    const stream = new PassThrough();
    preview().events.terminal(stream);
    expect(link().input).toBe(stream);
    const wide = { ...SIZE, columns: 120 };
    link().resized(wide);
    expect(preview().sizes).toEqual([wide]);
  });

  it("reports scrolling to Rex, and a new file asks for a snapshot", () => {
    const made = showing();
    preview().events.shown(at(A, 5));
    expect(sent).toEqual([]);
    preview().events.scrolled(at(A, 17));
    preview().events.shown(at(C));
    preview().events.scrolled(at(C, 3));
    expect(sent).toEqual([
      { kind: "scrolled", block: ID, seq: 1, place: at(A, 17) },
      { kind: "checkpoint", block: ID, seq: 2 },
      { kind: "scrolled", block: ID, seq: 3, place: at(C, 3) },
    ]);
    expect(made.place()).toEqual(at(C, 3));
  });

  it("ends the terminal as done when the reader quits, and keeps the place", async () => {
    const made = showing();
    await preview().exit(QUIT);
    expect(link().ending).toEqual({ kind: "done" });
    expect(made.place()).toEqual(at(A, 5));
  });

  it("ends the terminal with its error when it fails, and starts again when Rex asks", async () => {
    const made = showing();
    await preview().exit({ kind: "failed", message: "boom" });
    expect(link().ending).toEqual({ kind: "failed", message: "boom" });
    open(made, 2);
    expect(previews).toHaveLength(2);
    expect(preview().spec.at).toEqual(at(A, 5));
  });

  it("is not heard once it was told to go", async () => {
    const leaving = [swapping, () => { const made = showing(); made.canceled(1); return made; }, () => { const made = showing(); open(made, 2); return made; }];
    for (const make of leaving) {
      const made = make();
      const old = previews.find((one) => one.stops.length > 0)!;
      const [place, input, count] = [made.place(), link().input, sent.length];
      const stream = new PassThrough();
      old.events.terminal(stream);
      old.events.shown(at(C));
      old.events.scrolled(at(C, 8));
      expect(made.place()).toEqual(place);
      expect(link().input).toBe(input);
      expect(sent).toHaveLength(count);
      // Its terminal is still read, or it could not finish.
      expect(stream.readableFlowing).toBe(true);
      previews = [];
      links = [];
      sent = [];
    }
  });
});

describe("the connection ends", () => {
  it("leaves the block idle at its place, and Rex can open it again", () => {
    for (const make of [showing, swapping]) {
      for (const end of [(made: Block) => made.canceled(1), () => link().lose()]) {
        const made = make();
        const place = made.place();
        const app = preview();
        end(made);
        expect(app.stops).toHaveLength(1);
        expect(made.place()).toEqual(place);
        open(made, 2);
        expect(preview()).not.toBe(app);
        expect(preview().spec.at).toEqual(place);
      }
    }
  });

  it("says canceled for a cancel, and nothing for one of another stream", () => {
    const made = showing();
    made.canceled(9);
    expect(link().ending).toBeNull();
    made.canceled(1);
    expect(link().ending).toEqual({ kind: "canceled" });
  });

  it("does not disturb a newer connection", () => {
    const made = showing();
    open(made, 2);
    link(0).lose();
    made.canceled(1);
    expect(link(1).ending).toBeNull();
    expect(preview(1).stops).toHaveLength(0);
  });
});

describe("stop", () => {
  it("waits for every app, also for one that was already leaving", async () => {
    const made = swapping();
    const first = preview();
    open(made, 2);
    const second = preview();
    let stopped = false;
    const stop = made.stop("keep", 700).then(() => (stopped = true));
    expect(link().ending).toEqual({ kind: "stopped" });
    expect([first.stops.at(-1), second.stops.at(-1)]).toEqual([700, 700]);
    await first.exit(QUIT);
    expect(stopped).toBe(false);
    await second.exit(QUIT);
    await stop;
    expect(made.place()).toEqual(at(B));
  });

  it("starts nothing in a closed block", async () => {
    const made = swapping();
    const stop = made.stop("close");
    await preview().exit(QUIT);
    await stop;
    open(made, 2);
    expect(previews).toHaveLength(1);
    expect(links).toHaveLength(1);
    expect(made.place()).toBeNull();
  });
});
