#!/usr/bin/env node
// Picks what to run before cli.ts loads, because cli.ts loads pixel.
import { runNative } from "./native-binary";
import { chooseRenderer, pickHere } from "./renderer";

// The Rex plugin in rex/init.lua runs this for its preview block.
if (process.argv[2] === "--rex") require("./rex/main");
else preview();

function preview(): void {
  const choice = chooseRenderer(process.argv.slice(2), process.env);
  const pick = pickHere(choice);
  switch (pick.kind) {
    case "none":
      fail(pick.reason);
      break;
    case "pixel":
      process.argv.splice(2, Infinity, ...choice.args);
      require("./cli");
      break;
    case "native":
      runNative(pick.binary, choice.args).then(
        (code) => process.exit(code),
        (error: unknown) => fail(error instanceof Error ? error.message : String(error)),
      );
      break;
  }
}

function fail(message: string): never {
  process.stderr.write(`terminal-markdown-render: ${message}\n`);
  process.exit(1);
}
