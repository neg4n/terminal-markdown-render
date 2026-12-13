#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { BASELINE_COMMIT } = require("./api-baseline");
const { largeCorpus, smallCorpus } = require("./corpus");
const { compareChains, rendererRunForWholeCorpus } = require("./renderer-matrix");

const PARTS = ["windows", "app", "renderer"];

function parseArgs(argv) {
  const options = {
    baseline: null,
    current: path.resolve(__dirname, "..", ".."),
    corpus: "small",
    only: null,
    limit: Infinity,
  };
  for (let index = 0; index < argv.length; index += 2) {
    const [flag, value] = [argv[index], argv[index + 1]];
    if (value === undefined) usage(`${flag} needs a value`);
    if (flag === "--baseline") options.baseline = path.resolve(value);
    else if (flag === "--current") options.current = path.resolve(value);
    else if (flag === "--corpus" && (value === "small" || value === "large")) options.corpus = value;
    else if (flag === "--only" && PARTS.includes(value)) options.only = value;
    else if (flag === "--limit" && Number.isInteger(Number(value)) && Number(value) > 0) options.limit = Number(value);
    else usage(`unknown option ${flag} ${value}`);
  }
  if (!options.baseline) usage("--baseline is required");
  for (const root of [options.baseline, options.current]) {
    if (!fs.existsSync(path.join(root, "dist", "render.js"))) usage(`${root} has no build: run pnpm build there`);
  }
  if (options.current !== options.baseline) refuseOtherBaselineCommit(options.baseline);
  return options;
}

function refuseOtherBaselineCommit(root) {
  let commit;
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    usage(`${root} is not a git checkout: --baseline must be a checkout of commit ${BASELINE_COMMIT}`);
  }
  if (!commit.startsWith(BASELINE_COMMIT)) {
    usage(
      `${root} is at commit ${commit.slice(0, 7)}, but api-baseline.js reads the build of commit ` +
        `${BASELINE_COMMIT}: check out ${BASELINE_COMMIT} there and run pnpm build`,
    );
  }
}

function usage(problem) {
  process.stderr.write(
    `${problem}\nusage: compare.js --baseline <dir> [--current <dir>] [--corpus small|large] ` +
      `[--only renderer|app|windows] [--limit <chains per group>]\n`,
  );
  process.exit(2);
}

class Difference extends Error {}

function firstDifference(a, b, at = []) {
  if (Object.is(a, b)) return null;
  if (typeof a === "string" && typeof b === "string") {
    let offset = 0;
    while (offset < a.length && offset < b.length && a[offset] === b[offset]) offset += 1;
    return { at, a, b, offset };
  }
  const objects = typeof a === "object" && typeof b === "object" && a !== null && b !== null;
  if (!objects || Array.isArray(a) !== Array.isArray(b)) return { at, a, b };
  if (Array.isArray(a)) {
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      const found = firstDifference(a[index], b[index], [...at, index]);
      if (found) return found;
    }
    return a.length === b.length ? null : { at: [...at, "length"], a: a.length, b: b.length };
  }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const found = firstDifference(a[key], b[key], [...at, key]);
    if (found) return found;
  }
  return null;
}

function describe({ at, a, b, offset }) {
  const lines = [`  field: ${at.length === 0 ? "(the value itself)" : at.join(".")}`];
  if (offset === undefined) {
    lines.push(`  baseline: ${clip(JSON.stringify(a))}`, `  current:  ${clip(JSON.stringify(b))}`);
    return lines.join("\n");
  }
  const from = Math.max(0, offset - 80);
  lines.push(
    `  offset: ${offset} (lengths ${a.length} and ${b.length})`,
    `  baseline: ${JSON.stringify(a.slice(from, offset + 80))}`,
    `  current:  ${JSON.stringify(b.slice(from, offset + 80))}`,
    `  ${" ".repeat(9 + JSON.stringify(a.slice(from, offset)).length)}^`,
  );
  return lines.join("\n");
}

function clip(text = "undefined") {
  return text.length > 400 ? `${text.slice(0, 400)}...` : text;
}

function compareEntries(where, [base, current]) {
  for (let index = 0; index < Math.max(base.length, current.length); index++) {
    const [label, a] = base[index] ?? ["(missing)", undefined];
    const [otherLabel, b] = current[index] ?? ["(missing)", undefined];
    if (label !== otherLabel) {
      throw new Difference(
        `${where}\n  entry ${index}: the baseline has "${label}", the current build has "${otherLabel}"`,
      );
    }
    const found = firstDifference(a, b);
    if (found) throw new Difference(`${where}, ${label}\n${describe(found)}`);
  }
  return base.length;
}

async function compareRenderer(options) {
  const fakes = require(path.join(options.baseline, "test", "mixed.js"));
  const { colors } = require(path.join(options.baseline, "test", "renderer.js"));
  const light = { ...colors, bg: "#ffffff", fg: "#000000", muted: "#666666", field: "#eeeeee", scheme: "light" };
  const colorsOf = (scheme) => (scheme === "dark" ? colors : light);
  const runs = [
    rendererRunForWholeCorpus(require("./api-baseline")(options.baseline), fakes),
    rendererRunForWholeCorpus(require("./api-current")(options.current), fakes),
  ];
  const groups = (options.corpus === "small" ? smallCorpus : largeCorpus)(options.baseline);
  const chains = groups.flatMap(({ chains }) => chains(options.limit).slice(0, options.limit));
  let documents = 0;
  let entries = 0;
  for await (const { where, builds } of compareChains(runs, chains, colorsOf)) {
    entries += compareEntries(`renderer: ${where}`, builds);
    await new Promise(setImmediate);
  }
  for (const chain of chains) documents += chain.docs.length;
  return `renderer: ${chains.length} chains, ${documents} documents, 2 colour schemes, ${entries} entries the same`;
}

function traceInItsOwnProcess([script, ...args], root, adapter) {
  const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tmr-compare-")), "trace.json");
  try {
    execFileSync(process.execPath, [path.join(__dirname, script), root, adapter, output, ...args], {
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 60_000,
    });
    return JSON.parse(fs.readFileSync(output, "utf8"));
  } finally {
    fs.rmSync(path.dirname(output), { recursive: true, force: true });
  }
}

function compareTraces(name, command, options) {
  const base = traceInItsOwnProcess(command, options.baseline, path.join(__dirname, "api-baseline.js"));
  const current = traceInItsOwnProcess(command, options.current, path.join(__dirname, "api-current.js"));
  for (let index = 0; index < Math.max(base.length, current.length); index++) {
    const a = base[index];
    const b = current[index];
    const found = firstDifference(a?.event ?? null, b?.event ?? null);
    if (found) {
      const step = (a ?? b).step;
      const before = base
        .slice(Math.max(0, index - 4), index)
        .map((entry) => `    ${clip(JSON.stringify(entry.event))}`)
        .join("\n");
      throw new Difference(
        `${name}: step "${step}", effect ${index}\n  effects before it:\n${before}\n` +
          `  baseline effect: ${clip(JSON.stringify(a?.event))}\n` +
          `  current effect:  ${clip(JSON.stringify(b?.event))}\n` +
          describe(found),
      );
    }
  }
  const steps = new Set(base.map((entry) => entry.step)).size;
  return `${name}: ${steps} steps, ${base.length} effects the same`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const started = performance.now();
  const wanted = (part) => options.only === null || options.only === part;
  const reports = [];
  try {
    if (wanted("windows")) reports.push(compareTraces("windows", ["windows-trace.js"], options));
    if (wanted("app")) {
      reports.push(compareTraces("app", ["app-trace.js", "main"], options));
      reports.push(compareTraces("app edges", ["app-trace.js", "edges"], options));
    }
    if (wanted("renderer")) reports.push(await compareRenderer(options));
  } catch (error) {
    if (!(error instanceof Difference)) throw error;
    process.stdout.write(`The builds differ.\n${error.message}\n`);
    process.exit(1);
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  process.stdout.write(`${reports.join("\n")}\nThe builds are the same (${options.corpus} corpus, ${seconds} s).\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(2);
});
