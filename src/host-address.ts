import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export interface Claimed {
  readonly kind: "claimed";
  readonly server: net.Server;
  stillOurs(): boolean;
  release(): void;
}

export type Claim = Claimed | { readonly kind: "served by another" };

export interface StuckHost {
  readonly address: string;
  // Taken when the CLI connected.
  readonly connectedTo: string | null;
  kill(pid: number, signal: NodeJS.Signals): void;
}

const HOST_SOCKET = /^host-.*\.sock$/;

// Takes the socket path unless a live process answers there. Two starters that both find a dead file can both end
// up listening, the first on a file the second replaced; the first finds out through stillOurs and retires.
export async function claimAddress(socket: string): Promise<Claim> {
  const server = net.createServer();
  if (await listened(server, socket)) return claimed(server, socket);
  if (await answers(socket)) return { kind: "served by another" };
  fs.rmSync(socket, { force: true });
  return (await listened(server, socket)) ? claimed(server, socket) : { kind: "served by another" };
}

export function pidFileOf(socket: string): string {
  return socket.replace(/\.sock$/, ".pid");
}

// Which file is at a path: inode numbers alone are reused once a file is deleted.
export function socketIdentity(socket: string): string | null {
  const stat = fs.statSync(socket, { bigint: true, throwIfNoEntry: false });
  return stat === undefined ? null : `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.ctimeNs}`;
}

// A host that accepts connections but never answers would make every later CLI wait out its deadline. Its CLIs
// that are still connected find it gone and recover as from any host that went away.
export function removeStuckHost({ address, connectedTo, kill }: StuckHost): void {
  const pid = pidIn(pidFileOf(address));
  if (pid === null || connectedTo === null || socketIdentity(address) !== connectedTo) return;
  fs.rmSync(address, { force: true });
  fs.rmSync(pidFileOf(address), { force: true });
  kill(pid, "SIGKILL");
}

// Hosts of other builds or environments leave their files behind when they are killed.
export async function removeStaleHosts(own: string): Promise<void> {
  const directory = path.dirname(own);
  for (const name of fs.readdirSync(directory)) {
    const socket = path.join(directory, name);
    if (socket === own || !HOST_SOCKET.test(name)) continue;
    if ((await probe(socket)) !== "refused") continue;
    fs.rmSync(socket, { force: true });
    fs.rmSync(pidFileOf(socket), { force: true });
  }
}

// mkdir's mode does nothing to a directory that already exists, and anyone who can write to it can put a socket
// of their own at the address.
export function privateDirectoryProblem(directory: string): string | null {
  if (!fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.statSync(directory);
  if (!stat.isDirectory()) return `${directory} is not a directory`;
  if (stat.uid !== process.getuid?.()) return `${directory} is owned by another user`;
  if ((stat.mode & 0o077) !== 0) return `${directory} can be used by other users (mode ${(stat.mode & 0o777).toString(8)})`;
  return null;
}

function pidIn(file: string): number | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
  const pid = Number(text);
  return /^[1-9][0-9]*$/.test(text) && Number.isSafeInteger(pid) ? pid : null;
}

function listened(server: net.Server, socket: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException): void => {
      server.off("listening", succeeded);
      // macOS reports EEXIST when two processes bind the same path at the same instant.
      if (error.code === "EADDRINUSE" || error.code === "EEXIST") resolve(false);
      else reject(error);
    };
    const succeeded = (): void => {
      server.off("error", failed);
      resolve(true);
    };
    server.once("error", failed);
    server.once("listening", succeeded);
    server.listen(socket);
  });
}

async function answers(socket: string): Promise<boolean> {
  const outcome = await probe(socket);
  if (outcome instanceof Error) throw outcome;
  return outcome === "answers";
}

function probe(socket: string): Promise<"answers" | "refused" | Error> {
  return new Promise((resolve) => {
    const connection = net.createConnection(socket, () => {
      connection.destroy();
      resolve("answers");
    });
    connection.on("error", (error: NodeJS.ErrnoException) => {
      resolve(error.code === "ECONNREFUSED" || error.code === "ENOENT" ? "refused" : error);
    });
  });
}

function claimed(server: net.Server, socket: string): Claimed {
  const own = socketIdentity(socket);
  writePid(pidFileOf(socket));
  let released = false;
  const stillOurs = (): boolean => own !== null && socketIdentity(socket) === own;
  return {
    kind: "claimed",
    server,
    stillOurs,
    release() {
      if (released) return;
      released = true;
      // Closing a server unlinks its path whatever file is there now. One that lost the path keeps listening on a
      // file nobody can reach until the process exits.
      if (stillOurs()) {
        fs.rmSync(pidFileOf(socket), { force: true });
        server.close();
      } else {
        server.unref();
      }
    },
  };
}

// Whole or not at all: a CLI reading half a pid would kill another process.
function writePid(file: string): void {
  const partial = `${file}.${process.pid}`;
  fs.writeFileSync(partial, String(process.pid));
  fs.renameSync(partial, file);
}
