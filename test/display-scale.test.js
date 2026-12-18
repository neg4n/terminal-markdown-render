const assert = require("node:assert/strict");
const { test } = require("node:test");

const { terminalDisplayScale } = require("../dist/display-scale.js");

// pid 300 is the CLI, 200 its shell, 100 the terminal application, 1 launchd.
const PROCESSES = ["  1     0", "100     1", "200   100", "300   200", "400   100"].join("\n");

function request(env = {}) {
  return { file: "/notes/a.md", tty: "/dev/null", env: { TERM: "xterm-kitty", ...env }, cliPid: 300 };
}

function displays(scaleFactors) {
  const asked = [];
  return {
    asked,
    scaleFactors: () => scaleFactors,
    scaleAt: (bounds) => {
      asked.push(bounds);
      return 1;
    },
  };
}

function commands(window = "10 20 800 600") {
  const ran = [];
  return {
    ran,
    run: async (file, args) => {
      ran.push([file, ...args]);
      return file === "ps" ? PROCESSES : `${window}\n`;
    },
  };
}

test("on a Mac with displays of different scales, the scale is that of the CLI's terminal window", async () => {
  const screens = displays([2, 1]);
  const shell = commands();
  assert.equal(await terminalDisplayScale(request(), screens, { platform: "darwin", run: shell.run }), 1);
  assert.deepEqual(screens.asked, [{ x: 10, y: 20, width: 800, height: 600 }]);
  const [ps, osascript] = shell.ran;
  assert.deepEqual(ps, ["ps", "-axo", "pid=,ppid="]);
  assert.deepEqual(osascript.slice(-2), ["200", "100"]);
});

test("nothing is looked up where pixel's own choice is right", async () => {
  const cases = [
    { platform: "linux", screens: [2, 1], env: {} },
    { platform: "darwin", screens: [2, 2], env: {} },
    { platform: "darwin", screens: [2, 1], env: { PIXEL_DISPLAY_SCALE: "2" } },
  ];
  for (const { platform, screens, env } of cases) {
    const shell = commands();
    assert.equal(await terminalDisplayScale(request(env), displays(screens), { platform, run: shell.run }), null);
    assert.deepEqual(shell.ran, []);
  }
});

test("no window found, or a command that fails, gives null", async () => {
  const empty = commands("");
  assert.equal(await terminalDisplayScale(request(), displays([2, 1]), { platform: "darwin", run: empty.run }), null);
  const failing = async () => {
    throw new Error("osascript: not allowed");
  };
  assert.equal(await terminalDisplayScale(request(), displays([2, 1]), { platform: "darwin", run: failing }), null);
});
