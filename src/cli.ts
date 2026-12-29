#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  GRAPHICS_SKIP_ENV,
  PASSTHROUGH_CONFIG_LINE,
  RENDERER_ENV,
  callerTty,
  cannotOpenPanes,
  detect,
} from "@zenbu-labs/pixel/terminal";
import type { Direction } from "@zenbu-labs/pixel/terminal";

import { CLI_PID_ENV } from "./alive";
import { fileProblem, placement } from "./args";
import { NO_GRAPHICS_EXIT, NO_PASSTHROUGH_EXIT } from "./graphics-probe";
import { rexEntry } from "./rex/setup";
import { ensureRuntime } from "./runtime";
import { previewShared } from "./shared-preview";
import { forwardSignals } from "./signals";

const USAGE = `usage: terminal-markdown-render <file.md> [--split right|left|down|up] [--size <0.2-0.95>]
       terminal-markdown-render --skill
       terminal-markdown-render --rex

Previews a Markdown file in this terminal pane. With --split, or when stdout is
not a terminal, the preview opens in a new pane next to this one.

tmdr is a shorter name for the same command.

AI agents: run terminal-markdown-render --skill to print the usage guidelines.

Keys: q or ctrl+c quits. ctrl+o, alt+left or ctrl+[ goes back to the document or
heading a link came from, and ctrl+i, alt+right or ctrl+] goes forward again. In
the outline's filter field, q types.

--renderer native draws with the system's WebKit instead of Electron. It is an
experiment, for Apple silicon Macs with macOS 15 or later and for x64 Linux with
WPE WebKit 2.54 or later. TMDR_RENDERER=native does the same.

--rex prints the init.lua entry that adds a Markdown preview block to Rex 1.1.
It is an experiment.
`;

const SKILL = path.join(__dirname, "..", "skills", "terminal-markdown-render", "SKILL.md");

const DIRECTIONS: readonly Direction[] = ["right", "left", "down", "up"];

const NO_PASSTHROUGH = `tmux does not pass images through to the terminal. Add this line to ~/.tmux.conf and reload it:\n  ${PASSTHROUGH_CONFIG_LINE}`;

const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGTERM", "SIGHUP", "SIGINT"];
const KILL_AFTER_MS = 3000;

interface Options {
  file: string;
  split: Direction | null;
  size: number | null;
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));

async function main(): Promise<void> {
  const commandLine = parseCommandLine(process.argv.slice(2));
  if (commandLine.values.skill) {
    process.stdout.write(fs.readFileSync(SKILL));
    return;
  }
  if (commandLine.values.rex) {
    // A block has no terminal to ask in, so the download happens here.
    if (!(await ensureRuntime())) process.exit(1);
    process.stdout.write(rexEntry(process.execPath));
    return;
  }
  const options = parseOptions(commandLine);
  const where = placement(options, process.stdout.isTTY);
  if (where.kind === "invalid") fail(where.reason);
  // Before a pane opens, so the command to fix it reaches whoever ran this one.
  if (!(await ensureRuntime())) process.exit(1);
  if (where.kind === "pane") {
    await openPane(options);
    return;
  }
  const images = imageProblem();
  if (images) fail(images);
  process.exit(await preview(options.file));
}

// Without graphics pixel draws text cells, where the page is an empty box. The probe runs in
// its own process so this one never reads the terminal that pixel is about to take over.
function imageProblem(): string | null {
  if (graphicsUnchecked()) return null;
  const probe = spawnSync(process.execPath, [path.join(__dirname, "graphics-probe.js")], { stdio: "inherit" });
  if (probe.status === NO_PASSTHROUGH_EXIT) return NO_PASSTHROUGH;
  if (probe.status === NO_GRAPHICS_EXIT) {
    return "this terminal cannot show images, because it has no Kitty graphics protocol.\nRun it in Ghostty, kitty, WezTerm or Rex.";
  }
  return null;
}

function graphicsUnchecked(): boolean {
  return Boolean(process.env[RENDERER_ENV] || process.env[GRAPHICS_SKIP_ENV]);
}

function parseOptions({ values, positionals }: ReturnType<typeof parseCommandLine>): Options {
  if (values.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  const [input, ...extra] = positionals;
  if (!input || extra.length > 0) fail(USAGE.trimEnd());
  const file = path.resolve(input);
  const problem = fileProblem(file);
  if (problem) fail(problem);
  return { file, split: parseDirection(values.split), size: parseSize(values.size) };
}

function parseCommandLine(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        split: { type: "string" },
        size: { type: "string" },
        help: { type: "boolean", short: "h" },
        skill: { type: "boolean" },
        rex: { type: "boolean" },
      },
    });
  } catch (error) {
    return fail(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE.trimEnd()}`);
  }
}

function parseDirection(raw: string | undefined): Direction | null {
  if (raw === undefined) return null;
  const found = DIRECTIONS.find((candidate) => candidate === raw);
  if (!found) fail(`invalid --split ${raw} (right, left, down, up)`);
  return found;
}

function parseSize(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0.2 || value > 0.95) {
    fail(`invalid --size ${raw} (fraction between 0.2 and 0.95)`);
  }
  return value;
}

async function openPane({ file, split, size }: Options): Promise<void> {
  const terminal = detect(size === null ? process.env : withRexSession(process.env));
  if (!terminal?.split || !terminal.getCurrentPane) fail(cannotOpenPanes(terminal));
  // In the new pane this message would close with it, unread.
  if (!graphicsUnchecked() && terminal.passthroughAllowed?.() === false) fail(NO_PASSTHROUGH);
  const tty = callerTty().path;
  const from = await terminal.getCurrentPane({ tty, cwd: process.cwd() });
  if (!from) fail(`could not work out which ${terminal.name} pane this is`);
  await terminal.split({
    from,
    direction: split ?? "right",
    command: [process.execPath, __filename, file],
    size,
    tty,
  });
}

// pixel only resizes a new Rex pane when REX_SESSION is set, and Rex shells set only REX_BLOCK
function withRexSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!env.REX_BLOCK || env.REX_SESSION) return env;
  try {
    const inspected = execFileSync("rex", ["block", "inspect", env.REX_BLOCK, "--json"], { encoding: "utf8" });
    const session = /"session_id":\s*"(session:[^"]+)"/.exec(inspected)?.[1];
    return session ? { ...env, REX_SESSION: session } : env;
  } catch {
    return env;
  }
}

// The terminal is ready for previewAlone whenever sharing gives up.
async function preview(file: string): Promise<number> {
  const shared = await previewShared(file);
  return shared.kind === "closed" ? shared.code : previewAlone(file);
}

function previewAlone(file: string): Promise<number> {
  const pixel = path.join(path.dirname(require.resolve("@zenbu-labs/pixel/package.json")), "dist", "bin.js");
  const app = path.join(__dirname, "app.js");
  // Chromium corrupts its disk caches when two processes share one profile, so each preview gets its own. Chromium
  // reads the switch anywhere on the command line; after the file, it leaves process.argv[2] to app.js.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-profile-"));
  const child = spawn(process.execPath, [pixel, app, "--", file, `--user-data-dir=${profile}`], {
    stdio: "inherit",
    env: { ...process.env, [CLI_PID_ENV]: String(process.pid) },
  });
  forwardSignals({ child, signals: FORWARDED_SIGNALS, source: process, graceMs: KILL_AFTER_MS });
  return new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  }).finally(() => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }));
}

function fail(message: string): never {
  process.stderr.write(`terminal-markdown-render: ${message}\n`);
  process.exit(1);
}
