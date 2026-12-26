// node:net in the engine bundle: the Unix socket server sync.ts runs, over the runtime's sync.* calls and events. The
// runtime owns the socket and frames its input as lines; each line reaches the socket's "data" listeners as the
// line's bytes and a newline, so json-lines.ts cuts it as it cuts Node's chunks.
import { native } from "./native";
import type { Native } from "./native";

const NEWLINE = "\n";

interface SocketEvents {
  data: [chunk: Uint8Array];
  error: [error: Error];
  close: [];
}

type Listener<E extends keyof SocketEvents> = (...args: SocketEvents[E]) => void;

export function createNet(port: () => Native) {
  const encoder = new TextEncoder();

  class Socket {
    readonly #client: number;
    readonly #listeners: { [E in keyof SocketEvents]: Listener<E>[] } = { data: [], error: [], close: [] };
    #unsent = "";
    #destroyed = false;
    // The runtime keeps the queue of what a client has not read, and drops a client that falls 1 MiB behind.
    readonly writableLength = 0;

    constructor(client: number) {
      this.#client = client;
    }

    get writable(): boolean {
      return !this.#destroyed;
    }

    // A failed send destroys the socket, so it never reports an error: "error" listeners are kept and not called.
    on<E extends keyof SocketEvents>(event: E, listener: Listener<E>): this {
      this.#listeners[event].push(listener);
      return this;
    }

    // Whole lines only: the runtime adds the newline back.
    write(text: string): boolean {
      if (this.#destroyed) return false;
      const lines = (this.#unsent + text).split(NEWLINE);
      this.#unsent = lines.pop() ?? "";
      for (const line of lines) port().call("sync.send", this.#client, line).catch(() => this.destroy());
      return true;
    }

    destroy(): this {
      if (this.#destroyed) return this;
      port().call("sync.drop", this.#client).catch(() => {});
      this.closed();
      return this;
    }

    received(line: string): void {
      if (this.#destroyed) return;
      const chunk = encoder.encode(line + NEWLINE);
      for (const listener of [...this.#listeners.data]) listener(chunk);
    }

    closed(): void {
      if (this.#destroyed) return;
      this.#destroyed = true;
      for (const listener of [...this.#listeners.close]) listener();
    }
  }

  class Server {
    maxConnections = Infinity;
    readonly #onConnection: (socket: Socket) => void;
    readonly #errorListeners: ((error: Error) => void)[] = [];
    readonly #clients = new Map<number, Socket>();
    #stop: (() => void)[] = [];

    constructor(onConnection: (socket: Socket) => void) {
      this.#onConnection = onConnection;
    }

    on(_event: "error", listener: (error: Error) => void): this {
      this.#errorListeners.push(listener);
      return this;
    }

    listen(path: string): this {
      const native = port();
      this.#stop = [
        native.on("sync.connected", ({ client }) => this.#connected(client)),
        native.on("sync.line", ({ client, line }) => this.#clients.get(client)?.received(line)),
        native.on("sync.closed", ({ client }) => {
          this.#clients.get(client)?.closed();
          this.#clients.delete(client);
        }),
      ];
      native.call("sync.listen", path).catch((error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        for (const listener of this.#errorListeners) listener(failure);
      });
      return this;
    }

    close(): this {
      for (const stop of this.#stop) stop();
      this.#stop = [];
      this.#clients.clear();
      port().call("sync.close").catch(() => {});
      return this;
    }

    #connected(client: number): void {
      if (this.#clients.size >= this.maxConnections) {
        port().call("sync.drop", client).catch(() => {});
        return;
      }
      const socket = new Socket(client);
      this.#clients.set(client, socket);
      socket.on("close", () => this.#clients.delete(client));
      this.#onConnection(socket);
    }
  }

  return {
    Socket,
    Server,
    createServer: (onConnection: (socket: Socket) => void): Server => new Server(onConnection),
  };
}

const net = createNet(native);

export default net;
export const { createServer } = net;
