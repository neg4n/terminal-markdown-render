// The engine's one port to the native runtime, over the wire format described in protocol.ts. This is the only module
// that touches window.webkit or prompt.

import { EVENTS } from "./protocol";
import type { Calls, Events, SyncCalls } from "./protocol";

export interface Native {
  call<K extends keyof Calls>(op: K, ...args: Parameters<Calls[K]>): Promise<ReturnType<Calls[K]>>;
  sync<K extends keyof SyncCalls>(op: K, ...args: Parameters<SyncCalls[K]>): ReturnType<SyncCalls[K]>;
  // Returns the function that removes the listener.
  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void;
  // The bytes of a file, without JSON or base64 on the way.
  readFile(path: string): Promise<Uint8Array>;
}

// What the engine view offers the port. In WebKit it is the message handler, prompt and fetch; tests pass a fake.
export interface NativeHost {
  post(message: { op: string; args: readonly unknown[] }): Promise<unknown>;
  prompt(message: string, defaultText: string): string | null;
  fetch(url: string): Promise<Response>;
  // Installs the function the runtime calls as __tmdr.dispatch([{ event, payload }, ...]).
  expose(dispatch: (batch: unknown) => void): void;
}

// A failed call. `code` is the errno name a file operation's message starts with, as on Node's system errors, so the
// kept code that reads error.code works unchanged.
export class NativeError extends Error {
  override name = "NativeError";
  readonly code: string | undefined;

  constructor(message: string) {
    super(message);
    this.code = /^([A-Z][A-Z0-9_]*): /.exec(message)?.[1];
  }
}

export const SYNC_PROMPT = "tmdr-sync";

const EVENT_NAMES: ReadonlySet<string> = new Set(EVENTS);

type Listener = (payload: unknown) => void;

export function createNative(host: NativeHost): Native {
  const listeners = new Map<string, Set<Listener>>();
  host.expose((batch) => dispatch(listeners, batch));
  return {
    async call(op, ...args) {
      let answered: unknown;
      try {
        answered = await host.post({ op, args });
      } catch (error) {
        throw new NativeError(rejectionMessage(error));
      }
      return answeredAs(answered);
    },
    sync(op, ...args) {
      const reply = host.prompt(SYNC_PROMPT, JSON.stringify({ op, args }));
      if (reply === null) throw new NativeError(`the runtime did not answer ${op}`);
      const parsed: unknown = JSON.parse(reply);
      if (typeof parsed === "object" && parsed !== null) {
        if ("ok" in parsed) return answeredAs(parsed.ok);
        if ("err" in parsed && typeof parsed.err === "string") throw new NativeError(parsed.err);
      }
      throw new NativeError(`the runtime answered ${op} with ${reply}`);
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      listeners.set(event, set);
      // The runtime sends each event with its protocol payload; the payload is taken as that type here, once.
      const wrapped: Listener = (payload) => listener(answeredAs(payload));
      set.add(wrapped);
      return () => set.delete(wrapped);
    },
    async readFile(path) {
      const response = await host.fetch(`tmdr://engine/fs?path=${encodeURIComponent(path)}`);
      if (response.status === 404) throw new NativeError(`ENOENT: no such file or directory, open '${path}'`);
      if (!response.ok) throw new NativeError(`EIO: i/o error (status ${response.status}), open '${path}'`);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

// The runtime answers every op with the result type protocol.ts gives it: packages/tmdr-native/bridge_gen.blood is generated from
// that file. So an answer is trusted to be of that type at this one place, where it crosses into the engine.
function answeredAs<T>(answered: unknown): T {
  return answered as T;
}

interface WireEvent {
  event: string;
  payload: unknown;
}

// The runtime sends a list of { event, payload } (protocol.ts), taken as that here, as every answer is. An event name
// the protocol does not list means the two sides were built from different lists.
function dispatch(listeners: ReadonlyMap<string, ReadonlySet<Listener>>, batch: unknown): void {
  for (const { event, payload } of answeredAs<readonly WireEvent[]>(batch)) {
    if (!EVENT_NAMES.has(event)) throw new TypeError(`unknown event: ${event}`);
    for (const listener of [...(listeners.get(event) ?? [])]) {
      // A listener that throws does not keep the rest of the batch from its listeners; its error is reported as an
      // uncaught error of its own.
      try {
        listener(payload);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }
}

function rejectionMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : String(error);
}

// The engine view's globals. Declared here, for this module only: nothing else may reach them.
declare const webkit: { messageHandlers: { call: { postMessage(message: unknown): Promise<unknown> } } };

const WEBKIT: NativeHost = {
  post: (message) => webkit.messageHandlers.call.postMessage(message),
  prompt: (message, defaultText) => globalThis.prompt(message, defaultText),
  fetch: (url) => globalThis.fetch(url),
  expose(dispatch) {
    Reflect.set(globalThis, "__tmdr", { dispatch });
  },
};

let shared: Native | undefined;

// The port of the engine view, made on first use, so that importing this module outside WebKit touches nothing.
export function native(): Native {
  shared ??= createNative(WEBKIT);
  return shared;
}
