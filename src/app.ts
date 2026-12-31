import "./trackpad";

import path from "node:path";

import { app } from "@zenbu-labs/pixel/electron";

import { CLI_PID_ENV, parsePid, whenAnyExits } from "./alive";
import { openPane } from "./pane";
import { LOCAL, startShared } from "./shared";

const file = process.argv[2];
if (!file) throw new Error("usage: <electron> dist/bootstrap.js dist/app.js <file.md>");

const cliPid = parsePid(process.env[CLI_PID_ENV]);
const pane = openPane(
  {
    file: path.resolve(file),
    authority: LOCAL,
    terminal: { kind: "inherited" },
    livesWith: cliPid ?? process.pid,
    onClosed: (code) => app.exit(code),
  },
  startShared(),
);

whenAnyExits(cliPid === null ? [process.ppid] : [process.ppid, cliPid], () => pane.stop());
