import fs from "node:fs";
import type net from "node:net";
import path from "node:path";

import { STOP_SIGNALS } from "./close-reason";
import type { CloseReason, StopSignal } from "./close-reason";
import { readLines } from "./json-lines";

// The connection between one CLI and the host that draws its pane, both ends. One connection is one pane: it opens
// with the request, and the pane ends when either side lets go. The CLI sends {"op":"open"|"resize"|"close"}, the
// host answers {"ev":"opened"|"refused"} and later one of {"ev":"closed"|"moved"}; UTF-8 JSON, one per line.

export type TtyPath = string & { readonly __brand: "TtyPath" };

export function isTtyPath(value: string): value is TtyPath {
  if (!value.startsWith("/dev/") || path.normalize(value) !== value) return false;
  try {
    return fs.statSync(value).isCharacterDevice();
  } catch {
    return false;
  }
}

export interface PaneRequest {
  readonly file: string;
  readonly tty: TtyPath;
  // The CLI's whole environment: pixel reads the terminal's kind, scale and graphics path from it.
  readonly env: Readonly<Record<string, string>>;
  readonly cliPid: number;
}

export interface Refusal {
  readonly kind: "refused";
  readonly because: string;
}

export type Ending =
  | { readonly kind: "closed"; readonly code: number }
  // The host gave the terminal back restored and will not show this pane again.
  | { readonly kind: "moved" }
  // The host went without a word: the terminal may still be raw.
  | { readonly kind: "lost" };

export type Answer =
  | { readonly kind: "opened"; readonly pane: RemotePane }
  | Refusal
  | { readonly kind: "lost" }
  // No answer by the deadline, and the host did not close the connection once asked: its main thread is not running.
  // The terminal may still be raw.
  | { readonly kind: "stuck" };

export interface RemotePane {
  resized(): void;
  close(signal: StopSignal): void;
  abandon(): void;
  readonly ended: Promise<Ending>;
}

export interface Patience {
  readonly answerWithinMs: number;
  readonly now: () => number;
}

export interface LocalPane {
  resized(): void;
  stop(reason: CloseReason): void;
}

export interface PaneReport {
  closed(code: number): void;
  moved(): void;
}

export interface Ready<Prepared> {
  readonly kind: "ready";
  readonly prepared: Prepared;
}

export interface Opened {
  readonly kind: "opened";
  readonly pane: LocalPane;
}

// Opening is split so that the link, not the opener, keeps the rule a CLI's fallback rests on: the terminal is taken
// only in `open`, which is synchronous and is called only while the request is unexpired and its CLI connected.
export interface PaneOpener<Prepared> {
  prepare(request: PaneRequest): Promise<Ready<Prepared> | Refusal>;
  open(prepared: Prepared, report: PaneReport): Opened | Refusal;
}

export interface PaneService {
  refuseWaiting(because: string): void;
}

type ToHost =
  | {
      op: "open";
      file: string;
      tty: string;
      env: Readonly<Record<string, string>>;
      cliPid: number;
      expires: number;
    }
  | { op: "resize" }
  | { op: "close"; signal: StopSignal };

type ToCli = { ev: "opened" } | { ev: "refused"; because: string } | { ev: "closed"; code: number } | { ev: "moved" };

type FromCli = { op: "open"; request: PaneRequest; expires: number } | { op: "resize" } | { op: "close"; signal: StopSignal };

// The request carries an environment.
const MAX_LINE_BYTES = 1024 * 1024;
export const ANSWER_WITHIN_MS = 5000;
// An answer the host sent just before the request expired still gets through.
const LATE_ANSWER_MS = 500;
// A host still inside open() at the deadline holds the terminal; it stops that pane when it sees the CLI end the
// connection, before it closes it.
const CLOSE_WITHIN_MS = 1000;

export function requestPane(
  connection: net.Socket,
  request: PaneRequest,
  { answerWithinMs = ANSWER_WITHIN_MS, now = Date.now }: Partial<Patience> = {},
): Promise<Answer> {
  let stage: "asking" | "giving up" | "open" | "done" = "asking";
  let closing = false;
  let end: (ending: Ending) => void = () => {};
  const pane: RemotePane = {
    resized: () => send(connection, { op: "resize" }),
    close(signal) {
      if (closing) return;
      closing = true;
      send(connection, { op: "close", signal });
    },
    abandon: () => connection.destroy(),
    ended: new Promise((resolve) => (end = resolve)),
  };

  return new Promise((resolve) => {
    let closeWait: NodeJS.Timeout | undefined;
    const answer = (outcome: Answer): void => {
      if (stage !== "asking" && stage !== "giving up") return;
      clearTimeout(deadline);
      clearTimeout(closeWait);
      stage = outcome.kind === "opened" ? "open" : "done";
      resolve(outcome);
    };
    const reply = (outcome: Answer): void => {
      if (stage === "asking") answer(outcome);
    };
    const finish = (ending: Ending): void => {
      if (stage !== "open") return;
      stage = "done";
      end(ending);
    };
    const deadline = setTimeout(() => {
      stage = "giving up";
      connection.end();
      closeWait = setTimeout(() => {
        answer({ kind: "stuck" });
        connection.destroy();
      }, CLOSE_WITHIN_MS);
    }, answerWithinMs + LATE_ANSWER_MS);

    connection.on("error", () => {});
    connection.on("close", () => {
      answer({ kind: "lost" });
      finish({ kind: "lost" });
    });
    readLines(connection, MAX_LINE_BYTES, (line) => {
      const message = parseToCli(line);
      switch (message?.ev) {
        case "opened":
          reply({ kind: "opened", pane });
          break;
        case "refused":
          reply({ kind: "refused", because: message.because });
          break;
        case "closed":
          finish({ kind: "closed", code: message.code });
          break;
        case "moved":
          finish({ kind: "moved" });
          break;
      }
    });
    send(connection, { op: "open", ...request, expires: now() + answerWithinMs });
  });
}

export function servePanes<Prepared>(
  server: net.Server,
  opener: PaneOpener<Prepared>,
  now: () => number = Date.now,
): PaneService {
  const waiting = new Set<(because: string) => void>();
  server.on("connection", (socket) => serveConnection(socket, opener, now, waiting));
  return {
    refuseWaiting(because) {
      for (const refuse of [...waiting]) refuse(because);
    },
  };
}

type Stage = { kind: "asking" } | { kind: "preparing" } | { kind: "open"; pane: LocalPane } | { kind: "done" };

function serveConnection<Prepared>(
  socket: net.Socket,
  opener: PaneOpener<Prepared>,
  now: () => number,
  waiting: Set<(because: string) => void>,
): void {
  let stage: Stage = { kind: "asking" };
  const report: PaneReport = {
    closed: (code) => finish({ ev: "closed", code }),
    moved: () => finish({ ev: "moved" }),
  };

  waiting.add(refuse);
  socket.on("error", () => {});
  socket.on("end", gone);
  socket.on("close", gone);
  readLines(socket, MAX_LINE_BYTES, (line) => {
    if (stage.kind === "asking") ask(line);
    else if (stage.kind === "open") follow(stage.pane, line);
  });

  function ask(line: string): void {
    const message = parseFromCli(line);
    if (message?.op !== "open") {
      refuse("the first message was not a valid open request");
      return;
    }
    stage = { kind: "preparing" };
    void prepareThenOpen(message.request, message.expires);
  }

  async function prepareThenOpen(request: PaneRequest, expires: number): Promise<void> {
    const ready = await opener.prepare(request);
    if (stage.kind !== "preparing") return;
    if (ready.kind === "refused") return refuse(ready.because);
    if (now() >= expires) return refuse("the request expired");
    const opened = opener.open(ready.prepared, report);
    if (opened.kind === "refused") return refuse(opened.because);
    if (stage.kind !== "preparing") return;
    settle({ kind: "open", pane: opened.pane });
    send(socket, { ev: "opened" });
  }

  function follow(pane: LocalPane, line: string): void {
    const message = parseFromCli(line);
    if (message?.op === "resize") pane.resized();
    else if (message?.op === "close") pane.stop({ kind: "signal", signal: message.signal });
  }

  function refuse(because: string): void {
    if (stage.kind !== "asking" && stage.kind !== "preparing") return;
    settle({ kind: "done" });
    send(socket, { ev: "refused", because });
    socket.end();
  }

  function finish(message: ToCli): void {
    if (stage.kind === "done") return;
    settle({ kind: "done" });
    send(socket, message);
    socket.end();
  }

  function gone(): void {
    const left = stage;
    settle({ kind: "done" });
    if (left.kind === "open") left.pane.stop({ kind: "owner-gone" });
  }

  function settle(next: Stage): void {
    stage = next;
    if (next.kind !== "preparing") waiting.delete(refuse);
  }
}

function send(socket: net.Socket, message: ToHost | ToCli): void {
  if (socket.writable) socket.write(`${JSON.stringify(message)}\n`);
}

function parseFromCli(line: string): FromCli | null {
  const message = parseJson(line);
  if (typeof message !== "object" || message === null || !("op" in message)) return null;
  switch (message.op) {
    case "open":
      return parseOpen(message);
    case "resize":
      return { op: "resize" };
    case "close":
      return "signal" in message && isStopSignal(message.signal) ? { op: "close", signal: message.signal } : null;
    default:
      return null;
  }
}

function parseOpen(message: object): FromCli | null {
  if (!("file" in message && "tty" in message && "env" in message && "cliPid" in message && "expires" in message)) {
    return null;
  }
  const { file, tty, env, cliPid, expires } = message;
  if (typeof file !== "string" || !path.isAbsolute(file)) return null;
  if (typeof tty !== "string" || !isTtyPath(tty)) return null;
  if (typeof cliPid !== "number" || !Number.isInteger(cliPid) || cliPid <= 0) return null;
  if (typeof expires !== "number" || !Number.isFinite(expires)) return null;
  const environment = environmentOf(env);
  if (environment === null) return null;
  return { op: "open", request: { file, tty, env: environment, cliPid }, expires };
}

function environmentOf(value: unknown): Readonly<Record<string, string>> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  return entries.every((entry): entry is [string, string] => typeof entry[1] === "string")
    ? Object.fromEntries(entries)
    : null;
}

function isStopSignal(value: unknown): value is StopSignal {
  return STOP_SIGNALS.some((signal) => signal === value);
}

function parseToCli(line: string): ToCli | null {
  const message = parseJson(line);
  if (typeof message !== "object" || message === null || !("ev" in message)) return null;
  switch (message.ev) {
    case "opened":
      return { ev: "opened" };
    case "refused":
      return "because" in message && typeof message.because === "string"
        ? { ev: "refused", because: message.because }
        : null;
    case "closed":
      return "code" in message && typeof message.code === "number" && Number.isInteger(message.code)
        ? { ev: "closed", code: message.code }
        : null;
    case "moved":
      return { ev: "moved" };
    default:
      return null;
  }
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
