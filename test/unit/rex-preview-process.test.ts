import { buildSync } from "esbuild";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Duplex } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, test, vi } from "vitest";

import { launcherLog } from "../../src/pixel-launcher";
import { launchPreview, removeStaleDirectories } from "../../src/rex/preview-process";
import type { RunningPreview } from "../../src/rex/preview-process";
import type { FilePath, Place, TerminalSize } from "../../src/rex/wire";

const require = createRequire(import.meta.url);

// Short, because Unix socket paths must stay under about 100 bytes.
const directory = fs.mkdtempSync("/tmp/tmr-");
const temporary = path.join(directory, "t");
const state = path.join(directory, "s");
const stub = path.join(directory, "electron-stub");
const systemTemporary = process.env.TMPDIR;

// Stands in for Electron and the app, or for the native renderer: it connects to its terminal, answers with what it got, and serves the real sync
// socket. A line typed into the terminal tells it what to do.
beforeAll(() => {
  fs.mkdirSync(temporary);
  buildSync({
    entryPoints: [path.join(__dirname, "..", "..", "src", "sync.ts")],
    outfile: path.join(directory, "sync.js"),
    bundle: true,
    platform: "node",
    format: "cjs",
  });
  fs.writeFileSync(
    stub,
    `#!${process.execPath}
const fs = require("node:fs");
const net = require("node:net");
const { startSync } = require(${JSON.stringify(path.join(directory, "sync.js"))});
const native = process.argv.length === 3;
const file = process.argv[native ? 2 : 4];
const terminal = net.createConnection(process.env.PIXEL_TERMINAL_STREAM);
const say = (what) => terminal.write(JSON.stringify(what) + "\\n");
const leave = (code) => terminal.end("LAST", () => process.exit(code));
let sync;
const serve = () => (sync = startSync({
  onConnect: (reply) => reply({ file }),
  onPosition: (position) => say({ position }),
}));
say({ argv: process.argv.slice(2), env: process.env, pid: process.pid });
if (!process.env.STUB_LATE) serve();
if (process.env.STUB_STUBBORN) process.on("SIGTERM", () => {});
else process.on("SIGTERM", () => leave(native ? 143 : 0));
terminal.on("data", (data) => {
  say({ got: data.toString() });
  for (const line of data.toString().split("\\n")) {
    const [command, argument] = line.split(" ");
    if (command === "quit") leave(0);
    if (command === "crash") leave(3);
    if (command === "abort") process.kill(process.pid, "SIGKILL");
    if (command === "serve") serve();
    if (command === "scroll") sync.send({ file, line: Number(argument) });
    if (command === "open") sync.send({ file: argument });
  }
});
`,
  );
  fs.chmodSync(stub, 0o755);
});

const running: RunningPreview[] = [];
beforeEach(() => {
  process.env.TMPDIR = temporary;
});
afterAll(async () => {
  for (const preview of running) preview.stop(0);
  await Promise.all(running.map((preview) => preview.exited));
  if (systemTemporary === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = systemTemporary;
  fs.rmSync(directory, { recursive: true, force: true });
});

// A busy machine can take more than the default second to start a process.
vi.setConfig({ testTimeout: 20_000 });
const eventually = <Value>(read: () => Value) => expect.poll(read, { timeout: 10_000 });

const FILE = "/docs/a.md" as FilePath;
const SIZE: TerminalSize = { columns: 80, rows: 24, cellWidth: 8, cellHeight: 16 };
const report = (columns: number): string => `\x1b[48;24;${columns};384;${columns * 8}t`;
const directories = (parent = temporary): string[] => fs.readdirSync(parent).filter((name) => name.startsWith(`tmdr-rex-${process.pid}-`));

interface Launched {
  readonly preview: RunningPreview;
  readonly shown: Place[];
  readonly scrolled: Place[];
  type(text: string): void;
  terminal(): Duplex | null;
  output(): string;
  said<Key extends string>(key: Key): any[];
}

interface Launch {
  readonly line?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly renderer?: "native" | "pixel";
  readonly terminalEnv?: Readonly<Record<string, string>>;
}

function launch({ line = 1, env = {}, renderer = "pixel", terminalEnv = { TERM: "xterm-256color" } }: Launch = {}): Launched {
  const shown: Place[] = [];
  const scrolled: Place[] = [];
  let stream: Duplex | null = null;
  let output = "";
  const preview = launchPreview(
    renderer === "native" ? { kind: "native", binary: stub } : { kind: "pixel" },
    { at: { file: FILE, line }, size: SIZE, terminalEnv },
    {
      terminal(connected) {
        stream = connected;
        connected.on("data", (data) => (output += data));
      },
      shown: (place) => shown.push(place),
      scrolled: (place) => scrolled.push(place),
    },
    { PATH: process.env.PATH, PIXEL_ELECTRON_APP: stub, XDG_STATE_HOME: state, ...env },
  );
  running.push(preview);
  return {
    preview,
    shown,
    scrolled,
    type: (text) => stream?.write(text),
    terminal: () => stream,
    output: () => output,
    said: (key) =>
      output
        .split("\n")
        .filter((text) => text.startsWith(`{"${key}"`) && text.endsWith("}"))
        .map((text) => JSON.parse(text)),
  };
}

const connected = (app: Launched): Promise<unknown> => eventually(() => app.said("argv").length).toBe(1);

describe("starting", () => {
  it("runs the app on the file with a terminal that is a socket, and with nothing of another launch", async () => {
    const app = launch({ env: { PIXEL_TTY: "/dev/ttys001", TERMINAL_MARKDOWN_RENDER_CLI_PID: "4242", PIXEL_FPS: "60" } });
    await connected(app);
    const [{ argv, env }] = app.said("argv");
    expect(argv[0]).toMatch(/bootstrap\.js$/);
    expect(argv[1]).toMatch(/app\.js$/);
    expect(argv[2]).toBe(FILE);
    expect(argv[3]).toBe(`--user-data-dir=${path.join(path.dirname(env.PIXEL_TERMINAL_STREAM), "profile")}`);
    expect(env.PIXEL_TERMINAL_SIZE).toBe("80x24,640x384");
    expect(JSON.parse(env.PIXEL_TERMINAL_ENV)).toEqual({ TERM: "xterm-256color", PIXEL_TERMINAL_FEATURES: "local-terminal" });
    expect(env.PIXEL_FPS).toBe("60");
    expect(env).not.toHaveProperty("PIXEL_TTY");
    expect(env).not.toHaveProperty("TERMINAL_MARKDOWN_RENDER_CLI_PID");
    const [own] = directories();
    expect(fs.statSync(path.join(temporary, own!)).mode & 0o777).toBe(0o700);
    app.type("quit\n");
    await app.preview.exited;
  });

  it("runs the native renderer with the variables of the block's terminal, and none of the plugin's", async () => {
    const app = launch({
      renderer: "native",
      env: { TMUX: "/tmp/tmux,1,0", TERM_PROGRAM: "ghostty", KITTY_WINDOW_ID: "7", REX_BLOCK: "block:other", PIXEL_TTY: "/dev/ttys001", LANG: "pl_PL.UTF-8" },
      terminalEnv: { TERM: "xterm-rex", TERM_PROGRAM: "rex", REX_BLOCK: "block:own" },
    });
    await connected(app);
    const [{ argv, env }] = app.said("argv");
    expect(argv).toEqual([FILE]);
    expect(env).toMatchObject({ TERM: "xterm-rex", TERM_PROGRAM: "rex", REX_BLOCK: "block:own", LANG: "pl_PL.UTF-8", XDG_STATE_HOME: state });
    expect(env.PIXEL_TERMINAL_SIZE).toBe("80x24,640x384");
    for (const name of ["TMUX", "KITTY_WINDOW_ID", "PIXEL_TTY", "PIXEL_TERMINAL_ENV"]) expect(env).not.toHaveProperty(name);
    app.type("quit\n");
    expect(await app.preview.exited).toEqual({ kind: "quit" });
    expect(directories()).toEqual([]);
  });

  it("uses /tmp when the temporary directory is too deep for a socket", async () => {
    process.env.TMPDIR = path.join(temporary, "d".repeat(90));
    const app = launch();
    await connected(app);
    expect(directories("/tmp")).toHaveLength(1);
    app.preview.stop();
    await app.preview.exited;
    expect(directories("/tmp")).toHaveLength(0);
  });

  it("fails when Electron cannot be started, and leaves nothing behind", async () => {
    const { preview } = launch({ env: { PIXEL_ELECTRON_APP: path.join(directory, "missing") } });
    expect(await preview.exited).toMatchObject({ kind: "failed", message: expect.stringContaining("Electron") });
    expect(directories()).toEqual([]);
  });
});

describe("the size", () => {
  it("goes to the app as a terminal reports it, and twice when it is the same, so that everything is drawn again", async () => {
    const app = launch();
    app.preview.resize({ ...SIZE, columns: 100 });
    const got = (): string => app.said("got").map((what) => what.got).join("");
    await eventually(got).toBe(report(100));
    app.preview.resize({ ...SIZE, columns: 120 });
    await eventually(got).toBe(report(100) + report(120));
    app.preview.resize({ ...SIZE, columns: 120 });
    await eventually(got).toBe(report(100) + report(120) + report(119) + report(120));
    app.preview.stop();
    await app.preview.exited;
  });
});

it("tells the native renderer a size once, also the one it has", async () => {
  const app = launch({ renderer: "native" });
  await connected(app);
  app.preview.resize(SIZE);
  const got = (): string => app.said("got").map((what) => what.got).join("");
  await eventually(got).toBe(report(80));
  // Longer than pixel's second size would take.
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(got()).toBe(report(80));
  app.preview.stop();
  await app.preview.exited;
});

describe("the place on the page", () => {
  it("goes to the line it starts at, then follows the reader", async () => {
    const app = launch({ line: 40 });
    await eventually(() => app.said("position")).toEqual([{ position: { file: FILE, line: 40 } }]);
    expect(app.shown).toEqual([{ file: FILE, line: 40 }]);
    app.type("scroll 57\n");
    await eventually(() => app.scrolled).toEqual([{ file: FILE, line: 57 }]);
    app.type("open /docs/b.md\n");
    await eventually(() => app.shown.at(-1)).toEqual({ file: "/docs/b.md", line: 1 });
    app.preview.scrollTo(9);
    await eventually(() => app.said("position").at(-1)).toEqual({ position: { file: "/docs/b.md", line: 9 } });
    app.preview.stop();
    await app.preview.exited;
  });

  it("keeps the newest line until the app has a file open", async () => {
    const app = launch({ line: 40, env: { STUB_LATE: "1" } });
    await connected(app);
    app.preview.scrollTo(50);
    app.preview.scrollTo(60);
    app.type("serve\n");
    await eventually(() => app.said("position")).toEqual([{ position: { file: FILE, line: 60 } }]);
    app.preview.stop();
    await app.preview.exited;
  });

  it("is each preview's own", async () => {
    const [one, two] = [launch(), launch()];
    await eventually(() => [one.shown.length, two.shown.length]).toEqual([1, 1]);
    one.type("scroll 11\n");
    two.type("scroll 22\n");
    await eventually(() => [one.scrolled, two.scrolled]).toEqual([[{ file: FILE, line: 11 }], [{ file: FILE, line: 22 }]]);
    for (const { preview } of [one, two]) preview.stop();
    await Promise.all([one.preview.exited, two.preview.exited]);
  });
});

describe("the end", () => {
  it("comes after the last byte, with the files removed", async () => {
    const app = launch();
    await connected(app);
    app.type("quit\n");
    expect(await app.preview.exited).toEqual({ kind: "quit" });
    expect(app.output().endsWith("LAST")).toBe(true);
    expect(directories()).toEqual([]);
  });

  it("names the code and the log of a crash", async () => {
    const app = launch();
    await connected(app);
    app.type("crash\n");
    const exit = await app.preview.exited;
    expect(exit.kind).toBe("failed");
    expect(exit).toMatchObject({ message: expect.stringContaining("exit code 3") });
    expect(exit).toMatchObject({ message: expect.stringContaining(launcherLog({ XDG_STATE_HOME: state })) });
  });

  it("names the signal that ended the native renderer, and its log", async () => {
    const app = launch({ renderer: "native" });
    await connected(app);
    app.type("abort\n");
    const log = path.join(state, "terminal-markdown-render", "native.stderr.log");
    expect(await app.preview.exited).toEqual({
      kind: "failed",
      message: `the native renderer ended with SIGKILL. Full logs: ${log}`,
    });
  });

  it.each(["pixel", "native"] as const)("is asked for first, so that %s can leave the terminal as it was", async (renderer) => {
    const app = launch({ renderer });
    await connected(app);
    app.preview.stop(60_000);
    // A killed app would have failed.
    expect(await app.preview.exited).toEqual({ kind: "quit" });
  });

  it("is forced on an app that ignores SIGTERM", async () => {
    const app = launch({ env: { STUB_STUBBORN: "1" } });
    await connected(app);
    const [{ pid }] = app.said("argv");
    app.preview.stop(60_000);
    app.preview.stop(20);
    await app.preview.exited;
    expect(() => process.kill(pid, 0)).toThrow();
    expect(directories()).toEqual([]);
  });
});

test("directories of dead plugins are removed, and no others", () => {
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const make = (name: string, mode = 0o700): string => {
    fs.mkdirSync(path.join(temporary, name, "profile"), { recursive: true });
    fs.chmodSync(path.join(temporary, name), mode);
    return name;
  };
  const gone = make(`tmdr-rex-${dead}-abcdef`);
  const linked = `tmdr-rex-${dead}-linked`;
  const kept = [
    make(`tmdr-rex-${process.pid}-abcdef`),
    make("tmdr-profile-abcdef"),
    // Another user can plant these.
    make(`tmdr-rex-${dead}-shared`, 0o777),
    linked,
  ];
  fs.symlinkSync(path.join(temporary, "tmdr-profile-abcdef"), path.join(temporary, linked));
  removeStaleDirectories();
  const left = fs.readdirSync(temporary);
  expect(left).not.toContain(gone);
  expect(left).toEqual(expect.arrayContaining(kept));
  expect(fs.existsSync(path.join(temporary, "tmdr-profile-abcdef", "profile"))).toBe(true);
  for (const name of kept) fs.rmSync(path.join(temporary, name), { recursive: true });
});

// The stream variables are pixel's own and not documented, so a pixel upgrade that renames one fails here.
test("pixel reads the terminal from the variables the app gets", () => {
  const pixel = path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
  const { streamFromEnv, terminalFromEnv } = require(path.join(pixel, "dist", "terminal", "stream.js"));
  assert.deepEqual(streamFromEnv({ PIXEL_TERMINAL_STREAM: "/t.sock", PIXEL_TERMINAL_SIZE: "80x24,640x384" }), {
    socket: "/t.sock",
    cols: 80,
    rows: 24,
    widthPx: 640,
    heightPx: 384,
  });
  const described = { TERM: "xterm-256color", PIXEL_TERMINAL_FEATURES: "local-terminal" };
  assert.deepEqual(terminalFromEnv({ PIXEL_TERMINAL_ENV: JSON.stringify(described) }), described);
  assert.ok(fs.readFileSync(path.join(pixel, "dist", "pair", "handle.js"), "utf8").includes("\\x1b[48;${message.rows};${message.cols};"));
});
