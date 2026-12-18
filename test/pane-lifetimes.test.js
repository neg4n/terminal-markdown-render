const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

// A short directory: a Unix socket path must stay under about 100 bytes.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;
const { registered, terminals, userData, settle } = require("./fake-electron");
const { openPane } = require("../dist/pane.js");
const { startShared } = require("../dist/shared.js");

test.after(() => fs.rmSync(state, { recursive: true, force: true }));

const PANES = 50;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const polls = new Map();
const watchFile = fs.watchFile;
const unwatchFile = fs.unwatchFile;
fs.watchFile = (target, options, listener) => {
  polls.set(target, (polls.get(target) ?? 0) + 1);
  return watchFile(target, options, listener);
};
fs.unwatchFile = (target, listener) => {
  polls.set(target, (polls.get(target) ?? 0) - 1);
  return unwatchFile(target, listener);
};

const resources = () => process.getActiveResourcesInfo().filter((kind) => !kind.startsWith("FSReq")).sort();
const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
const listeners = () => ({ exit: process.listenerCount("exit"), SIGWINCH: process.listenerCount("SIGWINCH") });
const sockets = () => {
  try {
    return fs.readdirSync(path.join(state, "terminal-markdown-render"));
  } catch {
    return [];
  }
};

async function settled(snapshot, baseline) {
  for (let waited = 0; waited < 2000; waited += 20) {
    if (JSON.stringify(snapshot()) === JSON.stringify(baseline)) break;
    await wait(20);
  }
  return snapshot();
}

test("opening and closing 50 panes leaves no watcher, timer, process listener or socket behind", async () => {
  const shared = startShared();
  await settle();
  const before = { timers: timers(), resources: resources(), listeners: listeners(), sockets: sockets() };
  const closed = [];
  const expected = [];

  for (let index = 0; index < PANES; index++) {
    const directory = path.join(userData, `pane-${index}`);
    fs.mkdirSync(directory);
    const file = path.join(directory, "README.md");
    fs.writeFileSync(file, `# Pane ${index}\n\nSome text.\n`);
    const tty = `/dev/ttys${1000 + index}`;
    const pane = openPane(
      {
        file,
        authority: shared.nextAuthority(),
        terminal: { kind: "device", tty, env: {}, displayScale: index % 2 === 0 ? null : 2 },
        livesWith: process.pid,
        onClosed: (code) => closed.push([index, code]),
      },
      shared,
    );
    // A detached host never gets SIGWINCH for a pane's terminal, and eleven listeners would draw Node's leak warning.
    assert.equal(process.listenerCount("SIGWINCH"), before.listeners.SIGWINCH, `resize listener of pane ${index}`);
    const terminal = terminals.get(tty);
    const response = await registered.handler(new Request(terminal.url));
    assert.equal(response.status, 200);
    await response.text();
    terminal.finishLoad(terminal.url);
    await settle();
    terminal.input("mouseWheel");

    if (index % 3 === 0) {
      terminal.press("q");
      expected.push([index, 0]);
    } else if (index % 3 === 1) {
      terminal.press("c", { ctrl: true });
      expected.push([index, 0]);
    } else {
      pane.stop(100 + index);
      expected.push([index, 100 + index]);
    }
    pane.stop(1);
    assert.equal(timers(), before.timers, `timers left by pane ${index}`);
  }

  assert.deepEqual(closed, expected);
  assert.deepEqual(await settled(resources, before.resources), before.resources);
  assert.deepEqual(listeners(), before.listeners);
  assert.deepEqual(sockets(), before.sockets);
  assert.deepEqual([...polls].filter(([, count]) => count !== 0), []);
});

function documentIn(name) {
  const directory = path.join(userData, name);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "README.md");
  fs.writeFileSync(file, "# Paints\n");
  return file;
}

test("pixel's presenter gets shared frames and not the bitmap copy painted after each", () => {
  const shared = startShared();
  const tty = "/dev/ttys2001";
  const pane = openPane(
    {
      file: documentIn("paints"),
      authority: shared.nextAuthority(),
      terminal: { kind: "device", tty, env: {}, displayScale: null },
      livesWith: process.pid,
      onClosed: () => {},
    },
    shared,
  );
  const terminal = terminals.get(tty);
  const frame = { texture: { textureInfo: { metadata: {} } } };
  terminal.paint(frame);
  terminal.paint({});
  assert.deepEqual(terminal.presented, [frame]);
  pane.stop();
});

test("a pane that fails after taking the terminal gives it back, releases what it took and throws without reporting", async () => {
  const shared = startShared();
  await settle();
  const before = { listeners: listeners(), sockets: sockets() };
  const authority = shared.nextAuthority();
  const holder = openPane(
    {
      file: documentIn("holder"),
      authority,
      terminal: { kind: "device", tty: "/dev/ttys2002", env: {}, displayScale: null },
      livesWith: process.pid,
      onClosed: () => {},
    },
    shared,
  );
  const reported = [];
  const tty = "/dev/ttys2003";
  assert.throws(
    () =>
      openPane(
        {
          file: documentIn("failing"),
          authority,
          terminal: { kind: "device", tty, env: {}, displayScale: null },
          livesWith: process.ppid,
          onClosed: (code) => reported.push(code),
        },
        shared,
      ),
    /already routed/,
  );
  assert.notEqual(terminals.get(tty).stopped, null);
  assert.deepEqual(reported, []);
  assert.equal((await settled(sockets, [...before.sockets, `${process.pid}.sock`].sort())).includes(`${process.ppid}.sock`), false);
  holder.stop();
  assert.deepEqual(await settled(sockets, before.sockets), before.sockets);
  assert.deepEqual(listeners(), before.listeners);
});

test("a pane whose release fails part way still reports that it closed", () => {
  const shared = startShared();
  const failing = {
    ...shared,
    scheme: {
      report() {},
      forget() {
        throw new Error("cannot forget");
      },
    },
  };
  const closed = [];
  const tty = "/dev/ttys2004";
  openPane(
    {
      file: documentIn("release"),
      authority: shared.nextAuthority(),
      terminal: { kind: "device", tty, env: {}, displayScale: null },
      livesWith: process.pid,
      onClosed: (code) => closed.push(code),
    },
    failing,
  );
  assert.throws(() => terminals.get(tty).press("q"), /cannot forget/);
  assert.deepEqual(closed, [0]);
});
