#!/usr/bin/env node
// Runs terminal-markdown-render's own command with the same arguments, terminal, exit code and signals.
//
// It reads the command from the installed package's package.json `bin` field and runs it in a child process,
// so it keeps working when terminal-markdown-render moves, renames or rewrites its entry file, and whatever
// that file checks about how it was started holds as if it had been run directly.

import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "terminal-markdown-render";

// Signals a terminal sends to the whole foreground process group: the child already gets them.
const FROM_TERMINAL = ["SIGINT", "SIGQUIT"];
// Signals sent to this process alone, such as by `kill`: passed on to the child.
const FORWARDED = ["SIGTERM", "SIGHUP"];

function fail(message) {
  process.stderr.write(`tmdr: ${message}\n`);
  process.exit(1);
}

// The package directory. Node's resolver first, which also knows NODE_PATH and Yarn's unplugged packages;
// then node_modules folders from here upward, which still works if a future `exports` field hides package.json.
function packageDirectory() {
  const self = fs.realpathSync(fileURLToPath(import.meta.url));
  try {
    return path.dirname(fs.realpathSync(createRequire(self).resolve(`${PACKAGE}/package.json`)));
  } catch {
    // Not resolvable that way: walk up.
  }
  for (let directory = path.dirname(self); ; directory = path.dirname(directory)) {
    const candidate = path.join(directory, "node_modules", PACKAGE);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (path.dirname(directory) === directory) return null;
  }
}

// The entry file of terminal-markdown-render's command. `bin` is a path or an object of command names.
function command(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
  const { bin } = manifest;
  const entry = typeof bin === "string" ? bin : (bin?.[PACKAGE] ?? bin?.tmdr ?? Object.values(bin ?? {})[0]);
  if (typeof entry !== "string") fail(`${PACKAGE}@${manifest.version} has no command in its package.json bin field`);
  return path.resolve(directory, entry);
}

// A JavaScript entry runs with this Node, with any Node options from its shebang line
// (`#!/usr/bin/env -S node --enable-source-maps`). Anything else runs as an executable.
function invocation(entry) {
  const buffer = Buffer.alloc(256);
  const descriptor = fs.openSync(entry, "r");
  const head = buffer.toString("utf8", 0, fs.readSync(descriptor, buffer, 0, buffer.length, 0)).split("\n")[0];
  fs.closeSync(descriptor);
  const shebang = head.match(/^#!.*?\bnode(?:\s+(.*))?$/);
  if (shebang) return [process.execPath, [...(shebang[1]?.trim().split(/\s+/) ?? []), entry]];
  if (/\.[cm]?js$/.test(entry)) return [process.execPath, [entry]];
  return [entry, []];
}

// Ends this process the way the child ended. A signal is raised again, so the shell sees it; where that is not
// possible (Windows), the exit code is the conventional 128 plus the signal number.
function exitLike(code, signal) {
  if (signal === null) process.exit(code ?? 1);
  for (const name of [...FROM_TERMINAL, ...FORWARDED]) process.removeAllListeners(name);
  const fallback = 128 + (os.constants.signals[signal] ?? 0);
  try {
    process.kill(process.pid, signal);
  } catch {
    // Fall through to the exit code.
  }
  setTimeout(() => process.exit(fallback), 100);
}

const directory = packageDirectory();
if (directory === null) fail(`${PACKAGE} is not installed next to tmdr. Install tmdr again: npm i -g tmdr`);

const entry = command(directory);
if (!fs.existsSync(entry)) fail(`${PACKAGE} names ${entry} as its command, but the file is missing`);

const [file, args] = invocation(entry);
const child = spawn(file, [...args, ...process.argv.slice(2)], { stdio: "inherit" });

for (const signal of FROM_TERMINAL) process.on(signal, () => {});
for (const signal of FORWARDED) process.on(signal, () => child.kill(signal));

child.on("error", (error) => fail(`could not start ${entry}: ${error.message}`));
child.on("exit", exitLike);
