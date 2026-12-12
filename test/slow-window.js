const fs = require("node:fs");
const { mock } = require("node:test");

const { hidden, settle } = require("./fake-electron");

const NEVER = () => new Promise(() => {});

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function slowWindow(t, { startUp = 0, call, draw } = {}) {
  mock.timers.enable({ apis: ["setTimeout"] });
  hidden.startUpAfter(startUp ? () => wait(startUp) : null);
  hidden.answerAfter(call === NEVER ? NEVER : call ? () => wait(call) : null);
  const restoreDraw = draw ? hidden.drawWith(draw) : () => {};
  const writeSync = fs.writeSync;
  const lines = [];
  mock.method(fs, "writeSync", (fd, text, ...rest) => (fd === 2 ? lines.push(text) : writeSync(fd, text, ...rest)));
  t.after(() => {
    hidden.startUpAfter(null);
    hidden.answerAfter(null);
    restoreDraw();
    mock.timers.reset();
    mock.restoreAll();
  });
  return lines;
}

async function timed(promise) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let seconds = 0; seconds <= 600; seconds++) {
    await settle();
    if (settled) return { value: await promise, seconds };
    mock.timers.tick(1000);
  }
  throw new Error("still waiting after 600 seconds");
}

module.exports = { NEVER, slowWindow, timed, wait };
