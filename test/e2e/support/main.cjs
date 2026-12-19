// The app entry e2e's Electron engine starts: `<pixel's electron> <engine switches> main.cjs <launch arguments>`.
// pixel's bootstrap reads the app script from argv[2] and the file to preview after it, so the arguments are
// rearranged as pixel's own launcher passes them. The exit code the app chooses is written to TMR_E2E_EXIT_FILE,
// which is how a test reads it: the engine reports only that the app quit.
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");

const root = path.resolve(__dirname, "..", "..", "..");
const pixel = path.dirname(require.resolve("@zenbu-labs/pixel/package.json", { paths: [root] }));
const bootstrap = path.join(pixel, "dist", "bootstrap.js");

const after = process.argv.slice(process.argv.indexOf(__filename) + 1);
// macOS gets `-ApplePersistenceIgnoreState YES` from the engine; neither is a file to preview.
const files = after.filter((arg, i) => !arg.startsWith("-") && after[i - 1] !== "-ApplePersistenceIgnoreState");
process.argv = [process.argv[0], bootstrap, path.join(root, "dist", "app.js"), ...files];

const exit = app.exit.bind(app);
app.exit = (code = 0) => {
  if (process.env.TMR_E2E_EXIT_FILE) fs.writeFileSync(process.env.TMR_E2E_EXIT_FILE, String(code));
  exit(code);
};

require(bootstrap);
