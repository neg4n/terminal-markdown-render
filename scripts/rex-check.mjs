// Checks the native binary in a real Rex terminal: it opens a Markdown file in a pane and shows the page, scrolls,
// follows a link, reloads on save, goes back, and quits cleanly. The binary's own debug log says which frames it sent
// (TMDR_DEBUG_FRAMES=1 keeps a raw RGBA copy of each) and which window title it set.
//
//   node scripts/rex-check.mjs [--bin path] [--clean-env]
//
// --clean-env runs the binary with nothing but PATH=/usr/bin:/bin, HOME and the pane's TERM (and the check's own
// TMDR_DEBUG variables and state directory): no Node, no pnpm, nothing from the repository on the path.
//
// Needs a running Rex server and a built binary (packages/tmdr-native/build/tmdr). Opens one unfocused tab and closes it again.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const COLUMNS = 100;
const ROWS = 40;
const CELL = 36;
const WIDTH = COLUMNS * (CELL / 2);
const HEIGHT = ROWS * CELL;
const FRAME_FILE = "tmdr-tty-graphics-protocol-";

const { values } = parseArgs({ options: { bin: { type: "string" }, "clean-env": { type: "boolean" } } });
const bin = path.resolve(values.bin ?? path.join(root, "packages", "tmdr-native", "build", "tmdr"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
const rex = (...args) => execFileSync("rex", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let dir;
let block;

async function main() {
  if (!fs.existsSync(bin)) throw new Error(`no binary at ${bin}: build it with pnpm build:native, or pass --bin`);

  // Under /tmp: the editor socket below this directory must fit in 103 bytes.
  dir = fs.realpathSync(fs.mkdtempSync("/tmp/tmdr-check-"));
  const a = path.join(dir, "a.md");
  const b = path.join(dir, "b.md");
  const filler = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} with enough words to make the page scroll.`);
  fs.writeFileSync(a, `# Page A\n\n[Go to page B](b.md)\n\n${filler.join("\n\n")}\n`);
  fs.writeFileSync(b, "# Page B\n\n[Back to A](a.md)\n");

  let shown;
  await check("opens the page in a Rex pane", async () => {
    open(a);
    await until("a frame of the pane's size", 10_000, () => {
      const frame = frames().at(-1);
      return frame && frame.width === WIDTH && frame.height === HEIGHT;
    }, { detail: () => `latest frame: ${describeFrame(frames().at(-1))}` });
    shown = await settled();
    assert(shown.width === WIDTH && shown.height === HEIGHT, `frame is ${shown.width}x${shown.height}, not ${WIDTH}x${HEIGHT}`);
    await titled("a.md", 2000);
    // The page takes the terminal's colours, so its background is light or dark, and the text contrasts with it.
    const background = luminance(shown, 4, 4);
    assert(background > 200 || background < 60, `the corner is no page background: luminance ${background}`);
    const heading = inkIn(shown, { x: 0, y: 0, width: 600, height: 240 });
    assert(heading > 500, `no heading near the top left: ${heading} pixels contrast with the background`);
    return `${shown.width}x${shown.height}, ${background > 200 ? "light" : "dark"} page, title a.md`;
  });

  await check("scrolls with the wheel", async () => {
    for (let i = 0; i < 3; i++) send("\x1b[<65;600;700M");
    let moved;
    await until("the content to move up", 3000, () => {
      const frame = latest();
      moved = movedUp(shown, frame);
      return moved !== null;
    });
    await settled();
    for (let i = 0; i < 6; i++) send("\x1b[<64;600;700M");
    await until("the page to be back at its top", 3000, () => latest().pixels.equals(shown.pixels));
    return `content moved up ${moved} px, then back to the top`;
  });

  await check("follows a link", async () => {
    const before = await settled();
    const { x, y } = linkAt(before);
    send(`\x1b[<35;${x};${y}M`);
    send(`\x1b[<0;${x};${y}M`);
    send(`\x1b[<0;${x};${y}m`);
    await titled("b.md", 3000);
    await until("another page", 3000, () => !latest().pixels.equals(before.pixels));
    return `clicked ${x},${y}, title b.md`;
  });

  await check("reloads on save within 1 s", async () => {
    const before = await settled();
    const from = frames().length;
    const saved = Date.now();
    fs.writeFileSync(b, "# Page B has a much longer heading after the save\n\n[Back to A](a.md)\n");
    await until("a new frame with the saved heading", 1000, () => {
      if (frames().length <= from) return false;
      return inkIn(latest()) > inkIn(before) + 500;
    });
    return `the longer heading showed ${Date.now() - saved} ms after the write`;
  });

  await check("goes back with ctrl+o", async () => {
    await settled();
    send("\x1b[111;5u");
    await titled("a.md", 3000);
    return "title a.md";
  });

  await check("quits with q", async () => {
    await settled();
    send("q");
    const asked = Date.now();
    await until("the exit status", 2000, () => exitStatus() !== null, { exits: true });
    const took = Date.now() - asked;
    assert(exitStatus() === "EXIT=0", `the binary ended with ${exitStatus()}`);
    await until("the process to be gone", 2000, () => running().length === 0, {
      exits: true,
      detail: () => `still running: ${running()}`,
    });
    return `exit 0 after ${took} ms, no process left`;
  }, { exits: true });
}

function open(file) {
  const clean = values["clean-env"] ? `-i PATH=/usr/bin:/bin HOME=${quote(process.env.HOME ?? "/")} TERM="$TERM" ` : "";
  const command =
    `cd ${quote(dir)} && env ${clean}TMDR_DEBUG=1 TMDR_DEBUG_FRAMES=1 XDG_STATE_HOME=${quote(path.join(dir, "state"))} ` +
    `${quote(bin)} ${quote(file)} 2>${quote(logFile())}; echo EXIT=$? > ${quote(path.join(dir, "exit"))}`;
  const name = `tmdr-check-${randomBytes(3).toString("hex")}`;
  const created = JSON.parse(
    rex("window", "new", name, "--focus=false", "--keep-open", "--shell", "none", "--json", "--", "/bin/sh", "-c", command),
  );
  block = created.block_ids[0];
  if (!block) throw new Error(`rex window new returned no block: ${JSON.stringify(created)}`);
  const size = { columns: COLUMNS, rows: ROWS, cell_width_px: CELL / 2, cell_height_px: CELL };
  rex("block", "call", "-b", block, "resize", JSON.stringify(size));
}

function send(bytes) {
  rex("send", "-b", block, bytes);
}

const logFile = () => path.join(dir, "log");

function logLines() {
  try {
    return fs.readFileSync(logFile(), "utf8").split("\n").slice(0, -1);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function frames() {
  return logLines().flatMap((line) => {
    const match = /^tmdr frame file (\d+)x(\d+) (.+)$/.exec(line);
    return match ? [{ width: Number(match[1]), height: Number(match[2]), file: match[3] }] : [];
  });
}

// The pixels of the last frame the binary sent.
function latest() {
  const frame = frames().at(-1);
  if (!frame) throw new Error("no frame yet");
  const pixels = fs.readFileSync(frame.file);
  assert(pixels.length === frame.width * frame.height * 4, `${frame.file} holds ${pixels.length} bytes`);
  return { ...frame, pixels };
}

// The latest frame once none followed it for a moment, so that what comes next answers what the check does.
async function settled() {
  let count = frames().length;
  let since = Date.now();
  const deadline = since + 8000;
  while (Date.now() - since < 300) {
    assert(Date.now() < deadline, "frames never stopped");
    await sleep(20);
    const now = frames().length;
    if (now !== count) [count, since] = [now, Date.now()];
  }
  return latest();
}

function titles() {
  return logLines().flatMap((line) => {
    const match = /^tmdr event: call \d+ sync=false (\{"op":"title\.set".*\})$/.exec(line);
    return match ? [JSON.parse(match[1]).args[0]] : [];
  });
}

function titled(name, ms) {
  return until(`the title ${name}`, ms, () => titles().at(-1) === name, {
    detail: () => `titles so far: ${titles().join(", ")}`,
  });
}

function exitStatus() {
  try {
    return fs.readFileSync(path.join(dir, "exit"), "utf8").trim() || null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// The processes of this run: their command line holds the binary's path and this run's own file.
function running() {
  const pattern = `${bin} ${path.join(dir, "a.md")}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

function luminance({ pixels, width }, x, y) {
  const at = (y * width + x) * 4;
  return (pixels[at] + pixels[at + 1] + pixels[at + 2]) / 3;
}

// How many pixels of a region contrast with the page's background.
function inkIn(frame, region = { x: 0, y: 0, width: frame.width, height: frame.height }) {
  const background = luminance(frame, 4, 4);
  let count = 0;
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      if (Math.abs(luminance(frame, x, y) - background) > 100) count++;
    }
  }
  return count;
}

// How far up `after` shows the top of `before`, in pixels; null when it is not the same content higher up.
function movedUp(before, after) {
  if (before.pixels.equals(after.pixels)) return null;
  const stride = before.width * 4;
  const rows = 400;
  const top = after.pixels.subarray(0, rows * stride);
  for (let dy = 1; dy + rows <= before.height; dy++) {
    if (top.equals(before.pixels.subarray(dy * stride, (dy + rows) * stride))) return dy;
  }
  return null;
}

// The middle of the link, the first line of blue text from the top. The page takes its colours from the terminal, and
// a palette with no blue in it gives the link another colour: then the link is the second line of text, the one under
// the heading (the heading's rule runs across the page and is not text).
function linkAt(frame) {
  return blueLine(frame) ?? textLines(frame)[1] ?? assert(false, "no link in the frame: no blue text and no second line of text");
}

function middle(box) {
  return { x: Math.round((box.left + box.right) / 2), y: Math.round((box.top + box.bottom) / 2) };
}

function blueLine({ pixels, width, height }) {
  let box;
  for (let y = 0; y < height; y++) {
    let found = false;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (pixels[at + 2] - pixels[at] > 60 && pixels[at + 2] > pixels[at + 1]) {
        found = true;
        box ??= { left: x, right: x, top: y, bottom: y };
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.bottom = y;
      }
    }
    // A few rows without blue end the line.
    if (box && !found && y - box.bottom > 8) break;
  }
  return box ? middle(box) : null;
}

// The middles of the lines of text from the top: runs of rows with ink, where a row whose ink spans most of the page
// is a rule.
function textLines(frame) {
  const background = luminance(frame, 4, 4);
  const lines = [];
  let box = null;
  for (let y = 0; y < frame.height; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < frame.width; x++) {
      if (Math.abs(luminance(frame, x, y) - background) > 100) {
        if (left < 0) left = x;
        right = x;
      }
    }
    const rule = left >= 0 && right - left > frame.width * 0.6;
    if (left >= 0 && !rule) {
      box ??= { left, right, top: y, bottom: y };
      box.left = Math.min(box.left, left);
      box.right = Math.max(box.right, right);
      box.bottom = y;
    } else if (box && y - box.bottom > 4) {
      lines.push(middle(box));
      box = null;
    }
  }
  if (box) lines.push(middle(box));
  return lines;
}

function describeFrame(frame) {
  return frame ? `${frame.width}x${frame.height}` : "none";
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// Waits for `done`. Unless the wait is for the binary's end, an exit of the binary fails it at once.
async function until(what, ms, done, { detail = () => "", exits = false } = {}) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (done()) return;
    if (!exits && exitStatus() !== null) throw new Error(`the binary ended while the check waited for ${what}`);
    if (Date.now() > deadline) throw new Error(`waited ${ms} ms for ${what}. ${detail()}`.trim());
    await sleep(20);
  }
}

async function check(name, body, { exits = false } = {}) {
  const started = Date.now();
  try {
    const note = await body();
    if (!exits) assert(exitStatus() === null, `the binary ended early with ${exitStatus()}`);
    console.log(`ok   ${name}: ${note} (${Date.now() - started} ms)`);
  } catch (error) {
    const status = dir && exitStatus();
    console.log(`FAIL ${name}: ${error.message}${status ? ` [${status}]` : ""} (${Date.now() - started} ms)`);
    throw error;
  }
}

async function cleanUp() {
  if (block) {
    try {
      rex("block", "close", block);
    } catch (error) {
      console.error(`could not close ${block}: ${error.message}`);
    }
    block = undefined;
  }
  if (!dir) return;
  // A frame may still be written until the process is gone.
  await until("the process to end", 2000, () => running().length === 0, { exits: true }).catch(() => {
    for (const pid of running()) process.kill(Number(pid), "SIGKILL");
  });
  for (const { file } of frames()) {
    if (path.basename(file).startsWith(FRAME_FILE)) fs.rmSync(file, { force: true });
  }
  fs.rmSync(dir, { recursive: true, force: true });
  dir = undefined;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.once(signal, () => void cleanUp().finally(() => process.exit(1)));
}

try {
  await main();
  console.log("rex check passed");
} catch (error) {
  process.exitCode = 1;
  console.log(`rex check failed: ${error.message}`);
  if (dir) console.log(logLines().slice(-15).map((line) => `  ${line.slice(0, 200)}`).join("\n"));
} finally {
  await cleanUp();
}
