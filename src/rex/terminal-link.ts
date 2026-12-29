import net from "node:net";
import type { Duplex } from "node:stream";

import { frameReader, handshake } from "./wire";
import type { Ending, TerminalRequest, TerminalSize, ToRex } from "./wire";

// One terminal connection to Rex, and the bytes both ways between it and the app that draws there. It outlives an app
// when the block opens another file.

export interface TerminalLink {
  readonly stream: number;
  // The newest that Rex gave.
  readonly size: TerminalSize;
  readonly env: Readonly<Record<string, string>>;
  // An app is on its way: what is typed from now on waits for it.
  holdInput(): void;
  // The app has the terminal, and gets what waited.
  attach(app: Duplex): void;
  // What is typed from now on is for nobody. The app's bytes still go to Rex.
  dropInput(): void;
  // Shows the plugin's own words.
  say(text: string): void;
  // Sends what is queued, then closes. The first ending counts, later calls do nothing.
  finish(ending: Ending): void;
  // Resolves once Rex has been told how the connection ended.
  readonly closed: Promise<void>;
}

export interface LinkMeans {
  readonly endpoint: string;
  send(message: ToRex): void;
  onResize(size: TerminalSize): void;
  // The connection ended, or was never made, without finish().
  onLost(): void;
}

export type ConnectTerminal = (request: TerminalRequest, means: LinkMeans) => TerminalLink;

const MAX_HELD_BYTES = 64 * 1024;

type Input =
  | { readonly kind: "dropped" }
  | { readonly kind: "held"; readonly chunks: Uint8Array[]; bytes: number }
  | { readonly kind: "given"; readonly app: Duplex };

export const connectTerminal: ConnectTerminal = ({ block, stream, token, size: opened, env }, means) => {
  let size = opened;
  let input: Input = { kind: "dropped" };
  let drawing: Duplex | null = null;
  let ending: Ending | null = null;
  // Rex checks this against the bytes it read, without the handshake.
  let delivered = 0;

  const rex = net.createConnection(means.endpoint);
  rex.write(handshake(token));
  rex.on("error", () => rex.destroy());
  rex.on("drain", () => drawing?.resume());
  rex.on(
    "data",
    frameReader((frame) => {
      if (frame.kind === "input") return take(frame.bytes);
      size = frame.size;
      if (ending === null) means.onResize(size);
    }),
  );
  let toldRex = (): void => {};
  const closed = new Promise<void>((resolve) => (toldRex = resolve));
  rex.once("close", () => {
    const lost = ending === null;
    ending ??= { kind: "lost" };
    letGo();
    report(ending);
    if (lost) means.onLost();
  });

  // Called once every write has succeeded or failed, so the count is final.
  let reported = false;
  function report(how: Ending): void {
    if (reported) return;
    reported = true;
    means.send({ kind: "terminal-closed", block, stream, delivered, ending: how });
    toldRex();
  }

  function show(bytes: Uint8Array): boolean {
    return rex.write(bytes, (error) => {
      if (!error) delivered += bytes.length;
    });
  }

  function take(bytes: Uint8Array): void {
    switch (input.kind) {
      case "dropped":
        return;
      case "held": {
        // A copy, because a frame's bytes are a view of a whole read.
        const kept = Uint8Array.from(bytes.subarray(0, MAX_HELD_BYTES - input.bytes));
        if (kept.length > 0) input.chunks.push(kept);
        input.bytes += kept.length;
        return;
      }
      case "given":
        if (!input.app.write(bytes)) rex.pause();
        return;
    }
  }

  function dropInput(): void {
    input = { kind: "dropped" };
    rex.resume();
  }

  // An app that is still drawing is read to its end, so that it can finish.
  function letGo(): void {
    dropInput();
    drawing?.resume();
  }

  return {
    stream,
    env,
    closed,
    get size() {
      return size;
    },
    holdInput() {
      if (ending === null) input = { kind: "held", chunks: [], bytes: 0 };
    },
    attach(app) {
      drawing = app;
      app.on("data", (bytes: Uint8Array) => {
        if (ending === null && !show(bytes)) app.pause();
      });
      app.on("drain", () => rex.resume());
      app.once("close", () => {
        if (drawing === app) drawing = null;
        if (input.kind === "given" && input.app === app) dropInput();
      });
      if (ending !== null) return;
      const waiting = input.kind === "held" ? input.chunks : [];
      input = { kind: "given", app };
      for (const bytes of waiting) take(bytes);
    },
    dropInput,
    say: (text) => void show(Buffer.from(text)),
    finish(how) {
      if (ending !== null) return;
      ending = how;
      letGo();
      if (how.kind === "canceled") return void rex.destroy();
      // Rex keeps its side open until it has the report.
      rex.once("finish", () => report(how));
      rex.end();
    },
  };
};
