// What a trace process shares: a virtual clock, file calls that finish in a fixed order, and the list of effects.
const crypto = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const realSetImmediate = setImmediate;
const TIMEOUT_MAX = 2 ** 31 - 1;

// Node runs a timeout of less than 1 ms, or of more than TIMEOUT_MAX, after 1 ms.
function delayOf(ms) {
  const after = Number(ms);
  return after >= 1 && after <= TIMEOUT_MAX ? after : 1;
}

function installClock() {
  let now = 0;
  let order = 0;
  const timers = new Map();
  class Timer {
    constructor(callback, ms, args, every) {
      this.id = ++order;
      this.callback = callback;
      this.args = args;
      this.every = every === null ? null : delayOf(every);
      this.due = now + delayOf(ms);
      timers.set(this.id, this);
    }
    ref() {
      return this;
    }
    unref() {
      return this;
    }
    hasRef() {
      return true;
    }
    refresh() {
      this.due = now + (this.every ?? 1);
      return this;
    }
    [Symbol.toPrimitive]() {
      return this.id;
    }
  }
  const clear = (timer) => {
    if (timer instanceof Timer) timers.delete(timer.id);
    else if (typeof timer === "number") timers.delete(timer);
  };
  globalThis.setTimeout = (callback, ms, ...args) => new Timer(callback, ms, args, null);
  globalThis.setInterval = (callback, ms, ...args) => new Timer(callback, ms, args, ms);
  globalThis.clearTimeout = clear;
  globalThis.clearInterval = clear;
  const start = Date.UTC(2026, 0, 1);
  Date.now = () => start + now;

  const next = (onlyTimeouts) => {
    let first = null;
    for (const timer of timers.values()) {
      if (onlyTimeouts && timer.every !== null) continue;
      if (!first || timer.due < first.due || (timer.due === first.due && timer.id < first.id)) first = timer;
    }
    return first;
  };
  const fire = (timer) => {
    now = timer.due;
    if (timer.every === null) timers.delete(timer.id);
    else timer.due = now + timer.every;
    timer.callback(...timer.args);
  };
  return {
    now: () => now,
    // Fires the timers due within ms, one at a time, letting the promises each one starts run before the next.
    async runFor(ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        const timer = next(false);
        if (!timer || timer.due > end) break;
        fire(timer);
      }
      now = end;
      await flush();
    },
    // Fires timers until no timeout is left; intervals alone do not keep it running.
    async idle(limitMs = 120_000) {
      const end = now + limitMs;
      for (;;) {
        await flush();
        const timeout = next(true);
        if (!timeout) return;
        if (timeout.due > end) throw new Error(`still busy after ${limitMs} ms of virtual time`);
        const timer = next(false);
        if (timer) fire(timer);
      }
    },
    // Fires timers until promise settles; answers its value.
    async until(promise, limitMs = 120_000) {
      let settled = false;
      promise.then(
        () => (settled = true),
        () => (settled = true),
      );
      const end = now + limitMs;
      for (;;) {
        await flush();
        if (settled) return promise;
        const timer = next(false);
        if (!timer || timer.due > end) throw new Error(`a promise did not settle within ${limitMs} ms of virtual time`);
        fire(timer);
      }
    },
  };
}

async function flush(rounds = 50) {
  for (let round = 0; round < rounds; round++) await new Promise((resolve) => realSetImmediate(resolve));
}

// Every file call the app makes asynchronously runs synchronously and answers in the next microtask, so two calls
// finish in the order they were made, whatever the disk does. Only calls on paths `watched` accepts are recorded:
// module loading and bundled assets are not the app's files.
function orderFileCalls(record, watched) {
  const call = (name, target) => {
    if (watched(String(target))) record("fs", name, String(target));
  };
  const { readFileSync, statSync } = fs;
  const settled = (work) => {
    try {
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error);
    }
  };
  fs.promises.stat = (target, options) => {
    call("stat", target);
    return settled(() => statSync(target, options));
  };
  fs.promises.readFile = (target, options) => {
    call("readFile", target);
    return settled(() => readFileSync(target, options));
  };
  const { realpathSync, writeFileSync } = fs;
  fs.statSync = (target, options) => {
    call("statSync", target);
    return statSync(target, options);
  };
  fs.realpathSync = Object.assign((target, options) => {
    call("realpathSync", target);
    return realpathSync(target, options);
  }, realpathSync);
  fs.writeFileSync = (target, ...rest) => {
    call("writeFileSync", target);
    return writeFileSync(target, ...rest);
  };
  const { writeSync } = fs;
  fs.writeSync = (fd, text, ...rest) => {
    if (fd !== 2) return writeSync(fd, text, ...rest);
    record("stderr", String(text));
    return Buffer.byteLength(String(text));
  };
}

// Records the hidden windows the fake opens, the scripts each runs and when each is destroyed, by window number.
function recordWindows(hidden, BrowserWindow, record, canonicalScript) {
  const numbers = new Map();
  hidden.windows.push = function (window) {
    numbers.set(window, this.length);
    record("window opened", this.length, window.options?.webPreferences?.partition ?? null);
    return Array.prototype.push.call(this, window);
  };
  const { destroy, run } = BrowserWindow.prototype;
  BrowserWindow.prototype.destroy = function () {
    record("window destroyed", numbers.get(this));
    return destroy.call(this);
  };
  BrowserWindow.prototype.run = function (script) {
    record("window script", numbers.get(this), shortened(canonicalScript(script)));
    return run.call(this, script);
  };
}

// The base64 bundle the lexer window imports is long and the same in both builds; its digest stands for it.
function shortened(script) {
  return script.replace(/base64,[A-Za-z0-9+/=]+/g, (data) => `base64 sha256:${digest(data)}`);
}

function digest(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

// Paths differ between the builds and between runs; each known prefix becomes a name.
function normaliser(prefixes) {
  const sorted = Object.entries(prefixes)
    .flatMap(([name, prefix]) => [prefix, safeRealpath(prefix)].map((form) => [name, form]))
    .sort(([, a], [, b]) => b.length - a.length);
  const replace = (text) => {
    let out = text;
    for (const [name, prefix] of sorted) out = out.split(prefix).join(`<${name}>`);
    return out;
  };
  return (value) => JSON.parse(replace(JSON.stringify(value ?? null)));
}

function safeRealpath(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return target;
  }
}

// Points a require of "../dist/<name>" from a copy in this folder at the build under test.
function resolveDistFrom(root) {
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, ...rest) {
    if (request.startsWith("../dist/") && parent?.filename?.startsWith(__dirname + path.sep)) {
      return resolve.call(this, path.join(root, "dist", request.slice("../dist/".length)), parent, ...rest);
    }
    return resolve.call(this, request, parent, ...rest);
  };
}

// Every element is 20 pixels high and stacked in document order; a closed <details> hides all but its summary.
// Assigning scrollTo afterwards, as pane-page.js does, leaves this one in place.
function stubLayout(window) {
  const { document } = window;
  let scrolled = 0;
  const scrollTo = ({ top }) => {
    scrolled = Math.max(0, top);
  };
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => scrolled });
  Object.defineProperty(window, "scrollTo", { configurable: true, get: () => scrollTo, set: () => {} });
  const all = () => Array.prototype.slice.call(document.getElementsByTagName("*"));
  window.Element.prototype.getBoundingClientRect = function () {
    const top = all().indexOf(this) * 20 - scrolled;
    return { top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top };
  };
  window.Element.prototype.checkVisibility = function () {
    return !this.closest("details:not([open]) > :not(summary)");
  };
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    get: () => all().length * 20,
  });
}

function plain(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

module.exports = {
  digest,
  flush,
  installClock,
  normaliser,
  orderFileCalls,
  plain,
  recordWindows,
  resolveDistFrom,
  shortened,
  stubLayout,
};
