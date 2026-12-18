const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");

const { sharingFor } = require("../dist/share.js");

const STATE = "/tmp/tmr-state";

function situation({ env = {}, build = {}, ...rest } = {}) {
  return {
    env: { TERMINAL_MARKDOWN_RENDER_SHARE: "1", XDG_STATE_HOME: STATE, ...env },
    platform: "darwin",
    onTerminal: true,
    sandboxProblem: null,
    build: { version: "1.1.0", entry: "/opt/tmr/dist/host.js", entryMtimeMs: 1000, pixelVersion: "0.4.1", ...build },
    ...rest,
  };
}

function addressOf(given) {
  const sharing = sharingFor(given);
  assert.equal(sharing.kind, "shared");
  return sharing.address;
}

test("sharing is off unless TERMINAL_MARKDOWN_RENDER_SHARE is 1", () => {
  assert.equal(sharingFor(situation({ env: { TERMINAL_MARKDOWN_RENDER_SHARE: undefined } })).kind, "off");
  assert.equal(sharingFor(situation({ env: { TERMINAL_MARKDOWN_RENDER_SHARE: "0" } })).kind, "off");
  assert.equal(sharingFor(situation({ env: { TERMINAL_MARKDOWN_RENDER_SHARE: "yes" } })).kind, "off");
  assert.equal(sharingFor(situation()).kind, "shared");
});

test("a preview runs alone when pixel's launcher has to handle its launch", () => {
  for (const name of ["PIXEL_EMBED", "PIXEL_TERMINAL_STREAM", "PIXEL_SCREEN_SOCKET"]) {
    assert.equal(sharingFor(situation({ env: { [name]: "x" } })).kind, "alone", name);
  }
});

test("a preview runs alone without a terminal on stdin and stdout", () => {
  assert.equal(sharingFor(situation({ onTerminal: false })).kind, "alone");
});

test("a preview runs alone on a platform pixel does not draw on", () => {
  assert.equal(sharingFor(situation({ platform: "win32" })).kind, "alone");
  assert.equal(sharingFor(situation({ platform: "linux" })).kind, "shared");
});

test("a preview runs alone when Chromium's sandbox cannot start", () => {
  const sharing = sharingFor(situation({ platform: "linux", sandboxProblem: "AppArmor blocks user namespaces" }));
  assert.equal(sharing.kind, "alone");
  assert.match(sharing.because, /AppArmor blocks user namespaces/);
});

test("a preview runs alone when the socket path is too long for a Unix socket", () => {
  const sharing = sharingFor(situation({ env: { XDG_STATE_HOME: `/tmp/${"x".repeat(80)}` } }));
  assert.equal(sharing.kind, "alone");
});

test("the same build and environment give the same address, in the state directory", () => {
  const address = addressOf(situation());
  assert.equal(addressOf(situation()), address);
  assert.equal(path.dirname(address), path.join(STATE, "terminal-markdown-render"));
  assert.doesNotMatch(path.basename(address), /^\d+\.sock$/);
  assert.match(path.basename(address), /^host-[0-9a-f]{12}\.sock$/);
});

test("another build gets another address", () => {
  const address = addressOf(situation());
  for (const build of [
    { entry: "/elsewhere/dist/host.js" },
    { entryMtimeMs: 2000 },
    { version: "1.1.1" },
    { pixelVersion: "0.4.2" },
  ]) {
    assert.notEqual(addressOf(situation({ build })), address, JSON.stringify(build));
  }
});

test("a process-wide variable changes the address, a per-terminal one does not", () => {
  const address = addressOf(situation({ env: { PATH: "/bin", TERM: "xterm-kitty" } }));
  for (const env of [{ PIXEL_FPS: "30" }, { DISPLAY: ":1" }, { TERM_PROGRAM: "ghostty" }]) {
    assert.notEqual(addressOf(situation({ env: { PATH: "/bin", TERM: "xterm-kitty", ...env } })), address);
  }
  for (const env of [{ TERM: "xterm-ghostty" }, { TMUX: "/tmp/tmux-1/default,1,0" }, { PATH: "/usr/bin" }, { PIXEL_TTY: "/dev/ttys004" }]) {
    assert.equal(addressOf(situation({ env: { PATH: "/bin", TERM: "xterm-kitty", ...env } })), address);
  }
});

test("the order of the variables does not change the address", () => {
  const one = addressOf(situation({ env: { PIXEL_FPS: "30", DISPLAY: ":1" } }));
  const env = { DISPLAY: ":1", PIXEL_FPS: "30", TERMINAL_MARKDOWN_RENDER_SHARE: "1", XDG_STATE_HOME: STATE };
  assert.equal(addressOf({ ...situation(), env }), one);
});

test("the host's home, configuration, caches, proxies, language, time zone, Node options and browser change the address", () => {
  const address = addressOf(situation());
  const names = [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "LANGUAGE",
    "TZ",
    "NODE_OPTIONS",
    "NODE_EXTRA_CA_CERTS",
    "BROWSER",
  ];
  for (const name of names) {
    assert.notEqual(addressOf(situation({ env: { [name]: "/elsewhere" } })), address, name);
  }
  const otherState = addressOf(situation({ env: { XDG_STATE_HOME: "/tmp/tmr-other" } }));
  assert.notEqual(path.basename(otherState), path.basename(address));
});

test("a preview runs alone on a dumb terminal, which pixel's launcher refuses with its own message", () => {
  assert.equal(sharingFor(situation({ env: { TERM: "dumb" } })).kind, "alone");
  assert.equal(sharingFor(situation({ env: { TERM: "xterm-256color" } })).kind, "shared");
});
