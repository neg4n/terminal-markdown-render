import path from "node:path";

import { bootstrapScript, crashLine, electronBinary, headlessSwitches, LAUNCH_ONLY, launcherLog } from "../pixel-launcher";
import { stateDirectory } from "../sync";
import type { TerminalSize } from "./wire";

// What to start for a preview whose terminal is a socket. Both programs connect to PIXEL_TERMINAL_STREAM, start with
// the size in PIXEL_TERMINAL_SIZE, and take a new size in band, as a terminal reports it.

export interface Program {
  readonly command: string;
  readonly args: readonly string[];
  // Without the socket and the size, which are the same for both.
  readonly env: NodeJS.ProcessEnv;
  // Where its standard error goes.
  readonly logFile: string;
  // What Rex shows when it could not start, and when it ended with this code or signal.
  readonly name: string;
  crashed(how: number | NodeJS.Signals): string;
  // Whether the size it has already makes it draw everything again. If not, it needs another size first.
  readonly redrawsAtSameSize: boolean;
}

export interface ProgramSpec {
  readonly file: string;
  readonly env: NodeJS.ProcessEnv;
  readonly terminalEnv: Readonly<Record<string, string>>;
}

export function nativeProgram(binary: string, { file, env, terminalEnv }: ProgramSpec): Program {
  const logFile = path.join(stateDirectory(env), "native.stderr.log");
  return {
    command: binary,
    args: [file],
    env: { ...without(env, (name) => LAUNCH_ONLY.includes(name) || OF_A_TERMINAL.test(name)), ...terminalEnv },
    logFile,
    name: "the native renderer",
    crashed: (how) =>
      `the native renderer ended with ${typeof how === "number" ? `exit code ${how}` : how}. Full logs: ${logFile}`,
    redrawsAtSameSize: true,
  };
}

// `directory` is the preview's own, and goes when it ends.
export function pixelProgram(directory: string, { file, env, terminalEnv }: ProgramSpec): Program {
  const logFile = launcherLog(env);
  return {
    command: electronBinary(env),
    args: [
      bootstrapScript(),
      path.join(__dirname, "..", "app.js"),
      file,
      `--user-data-dir=${path.join(directory, "profile")}`,
      ...headlessSwitches(process.platform, env),
    ],
    env: {
      ...without(env, (name) => LAUNCH_ONLY.includes(name)),
      // The feature lets pixel pass pictures in shared memory.
      PIXEL_TERMINAL_ENV: JSON.stringify({ ...terminalEnv, PIXEL_TERMINAL_FEATURES: "local-terminal" }),
    },
    logFile,
    name: "Electron",
    crashed: (how) => crashLine(typeof how === "number" ? how : 128, logFile).trimEnd(),
    redrawsAtSameSize: false,
  };
}

// Rex's server may have been started in a terminal, and then the plugin has the variables of that one.
const OF_A_TERMINAL =
  /^(TERM|TERMINFO|TERMINFO_DIRS|TERM_.*|COLORTERM|COLORFGBG|LC_TERMINAL.*|TMUX.*|STY|(REX|KITTY|GHOSTTY|WEZTERM|ITERM|HERDR|TTY7|CMUX|SUPACODE|THURM|VSCODE)_.*)$/;

function without(env: NodeJS.ProcessEnv, drops: (name: string) => boolean): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !drops(name)));
}

export function streamVariables(address: string, { columns, rows, cellWidth, cellHeight }: TerminalSize): NodeJS.ProcessEnv {
  return {
    PIXEL_TERMINAL_STREAM: address,
    PIXEL_TERMINAL_SIZE: `${columns}x${rows},${columns * cellWidth}x${rows * cellHeight}`,
  };
}
