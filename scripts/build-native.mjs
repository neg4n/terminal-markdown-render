// Builds what the native runtime embeds, into packages/tmdr-native/gen/ (packages/tmdr-native/DESIGN.md, section 8):
//   engine.js      src/engine/main.ts as one IIFE for the engine view, with node:fs, node:path, node:url, node:os and
//                  node:net aliased to src/engine/node-*.ts, `process` from src/engine/node-process.ts, and KaTeX's
//                  stylesheet and fonts built in
//   engine.html    the engine view's document; the runtime evaluates engine.js in it
//   page.js        the page view's user script (src/engine/page-js.ts)
//   lexer.js       gpu-lexer as an IIFE that sets the global lex(code)
//   mermaid.min.js Mermaid, as the Electron app vendors it
//   SKILL.md       the agent guidelines tmdr --skill prints
//   ghostty.js, iterm2-list.applescript, iterm2-split.applescript
//                  the scripts pixel's Ghostty and iTerm2 modules hand to osascript, taken from the installed pixel so
//                  that a split sends the same text
//   THIRD-PARTY-NOTICES.md
//                  the licences of the packages above, for the npm package; not in the binary
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, "packages", "tmdr-native", "gen");
const require = createRequire(path.join(root, "package.json"));
const katexDist = path.dirname(require.resolve("katex"));
const engine = (file) => path.join(root, "src", "engine", file);

const NODE_MODULES = { fs: "node-fs.ts", path: "node-path.ts", url: "node-url.ts", os: "node-os.ts", net: "node-net.ts" };

const engineModules = {
  name: "tmdr-engine-modules",
  setup(build) {
    build.onResolve({ filter: /^node:(fs|path|url|os|net)$/ }, ({ path: name }) => ({
      path: engine(NODE_MODULES[name.slice("node:".length)]),
    }));
    build.onResolve({ filter: /^node:/ }, ({ path: name, importer }) => ({
      errors: [{ text: `${name}, imported by ${path.relative(root, importer)}, has no engine module` }],
    }));
    // src/katex-files.ts reads the katex package from disk; the engine has its files built in.
    build.onResolve({ filter: /\/katex-files$/ }, ({ importer }) =>
      importer === engine("katex-files.ts") ? undefined : { path: engine("katex-files.ts") },
    );
    build.onResolve({ filter: /^katex\/dist\/katex\.min\.css$/ }, () => ({ path: path.join(katexDist, "katex.min.css") }));
    build.onResolve({ filter: /^tmdr:katex-fonts$/ }, () => ({ path: "katex-fonts", namespace: "tmdr" }));
    build.onLoad({ filter: /^katex-fonts$/, namespace: "tmdr" }, () => {
      const fonts = Object.fromEntries(
        fs
          .readdirSync(path.join(katexDist, "fonts"))
          .filter((file) => file.endsWith(".woff2"))
          .map((file) => [file, fs.readFileSync(path.join(katexDist, "fonts", file)).toString("base64")]),
      );
      return { contents: `export default ${JSON.stringify(fonts)};`, loader: "js" };
    });
    // The Electron app's modules must not reach the engine.
    build.onResolve({ filter: /^@zenbu-labs\/pixel/ }, ({ path: name, importer, kind }) => ({
      errors: [{ text: `${name} (${kind}) is imported by ${path.relative(root, importer)}` }],
    }));
  },
};

const browser = { bundle: true, format: "iife", platform: "browser", target: "safari18", charset: "utf8", logLevel: "warning" };

async function buildEngine() {
  return build({
    ...browser,
    entryPoints: [engine("main.ts")],
    outfile: path.join(out, "engine.js"),
    plugins: [engineModules],
    inject: [engine("node-process.ts")],
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "text" },
    legalComments: "none",
    metafile: true,
  });
}

// page.js is text: pageApi and pageNative stringified, as page-script.ts's INSTALL is. The module that makes the text
// is bundled for Node and run here.
async function buildPageScript() {
  const cache = path.join(root, "node_modules", ".cache", "tmdr-native");
  fs.mkdirSync(cache, { recursive: true });
  const bundled = path.join(cache, "page-js.cjs");
  await build({
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    entryPoints: [engine("page-js.ts")],
    outfile: bundled,
    logLevel: "warning",
  });
  delete require.cache[bundled];
  const { PAGE_SCRIPT } = require(bundled);
  fs.writeFileSync(path.join(out, "page.js"), PAGE_SCRIPT);
}

async function buildLexer() {
  return build({
    ...browser,
    stdin: { contents: `import { parse } from "gpu-lexer";\nglobalThis.lex = parse;\n`, resolveDir: root, loader: "js" },
    outfile: path.join(out, "lexer.js"),
    metafile: true,
  });
}

function copyFiles() {
  fs.copyFileSync(path.join(root, "node_modules", "mermaid", "dist", "mermaid.min.js"), path.join(out, "mermaid.min.js"));
  fs.copyFileSync(path.join(root, "skills", "terminal-markdown-render", "SKILL.md"), path.join(out, "SKILL.md"));
  fs.writeFileSync(path.join(out, "engine.html"), `<!doctype html><meta charset="utf-8"><title>tmdr engine</title>\n`);
}

// pixel keeps these scripts in its compiled terminal modules: GHOSTTY_SCRIPT is exported, iTerm2's two are not, so
// they are read out of the module's text. A pixel that changes shape fails the build here.
function copyPaneScripts() {
  const terminals = path.join(path.dirname(require.resolve("@zenbu-labs/pixel/package.json")), "dist", "terminal", "terminals");
  const { GHOSTTY_SCRIPT } = require(path.join(terminals, "ghostty-script.js"));
  if (typeof GHOSTTY_SCRIPT !== "string") throw new Error("pixel's ghostty-script.js no longer exports GHOSTTY_SCRIPT");
  fs.writeFileSync(path.join(out, "ghostty.js"), GHOSTTY_SCRIPT);
  const iterm = fs.readFileSync(path.join(terminals, "iterm2.js"), "utf8");
  for (const [name, file] of [["LIST_SCRIPT", "iterm2-list.applescript"], ["SPLIT_SCRIPT", "iterm2-split.applescript"]]) {
    const found = new RegExp(`const ${name} = \`([^\`\\\\$]*)\`;`).exec(iterm);
    if (!found) throw new Error(`pixel's iterm2.js no longer has a plain ${name}`);
    fs.writeFileSync(path.join(out, file), found[1]);
  }
}

// The packages esbuild put into the bundles, the vendored Mermaid, which lists what is inside its own bundle, and pixel,
// whose pane scripts are copied.
function writeNotices(bundles) {
  const packages = new Set([path.join(root, "node_modules", "mermaid"), path.join(root, "node_modules", "@zenbu-labs", "pixel")]);
  for (const { metafile } of bundles) {
    for (const input of Object.keys(metafile.inputs)) {
      const found = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
      if (found) packages.add(path.resolve(found[1]));
    }
  }
  const sections = [...packages].map((dir) => {
    const { name, version, license } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const files = fs.readdirSync(dir).filter((file) => /^(licen[cs]e|notice|third_party_notices)/i.test(file)).sort();
    const texts = files.map((file) => fence(fs.readFileSync(path.join(dir, file), "utf8")));
    if (texts.length === 0 && !license) throw new Error(`${name} has no licence to put into the notices`);
    return { name, text: `## ${name} ${version}\n\n${texts.join("\n\n") || `Licence: ${license}. The package has no licence file.`}\n` };
  });
  sections.sort((a, b) => (a.name < b.name ? -1 : 1));
  const head = "# Third-party notices\n\nThe tmdr binary contains code from these packages.\n";
  fs.writeFileSync(path.join(out, "THIRD-PARTY-NOTICES.md"), [head, ...sections.map(({ text }) => text)].join("\n"));
}

function fence(text) {
  return `\`\`\`\`text\n${text.trim()}\n\`\`\`\``;
}

// packages/tmdr-native/shim/assets.c embeds the files with .incbin, which the C compiler does not report as inputs, so blood's
// object cache would keep an assets.o with the previous files. assets.c includes this header, whose text changes
// whenever an embedded file does.
function writeStamp() {
  const embedded = [...EMBEDDED.map((file) => path.join(out, file)), engine("protocol.ts")];
  const lines = embedded.map((file) => {
    const hash = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    return `// ${hash}  ${path.relative(path.join(root, "packages", "tmdr-native"), file)}`;
  });
  fs.writeFileSync(path.join(out, "assets-stamp.h"), `// Written by scripts/build-native.mjs: the embedded files' hashes.\n${lines.join("\n")}\n`);
}

const EMBEDDED = [
  "engine.js",
  "page.js",
  "lexer.js",
  "mermaid.min.js",
  "engine.html",
  "SKILL.md",
  "ghostty.js",
  "iterm2-list.applescript",
  "iterm2-split.applescript",
];

fs.mkdirSync(out, { recursive: true });
const [engineBundle, , lexerBundle] = await Promise.all([buildEngine(), buildPageScript(), buildLexer()]);
copyFiles();
copyPaneScripts();
writeNotices([engineBundle, lexerBundle]);
writeStamp();
for (const file of fs.readdirSync(out).sort()) {
  console.log(`packages/tmdr-native/gen/${file}  ${fs.statSync(path.join(out, file)).size} bytes`);
}
