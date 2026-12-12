// Renders every chain of the corpus with one build and lists what came out, as [label, value] entries in a fixed
// order, so two builds' lists can be compared entry by entry.
const path = require("node:path");

const { JSDOM } = require("jsdom");

const { plain, stubLayout } = require("./sandbox");

const SCHEMES = ["dark", "light"];

// One per build for the whole corpus, so both builds meet the same cache history.
function rendererRun(api, fakes) {
  const calls = [];
  const highlight = async (codes) => {
    calls.push(["highlight", [...codes]]);
    return fakes.highlight(codes);
  };
  const diagram = async (code, scheme) => {
    calls.push(["diagram", code, scheme]);
    return fakes.diagram(code, scheme);
  };
  const held = holder();
  const slowHighlight = (codes) => {
    calls.push(["highlight", [...codes]]);
    return held.run(() => fakes.highlight(codes));
  };
  const slowDiagram = (code, scheme) => {
    calls.push(["diagram", code, scheme]);
    return held.run(() => fakes.diagram(code, scheme));
  };
  return {
    api,
    pages: api.createRenderer({ highlight, diagram }),
    parts: api.createPageRenderer({ highlight, diagram }),
    slow: api.createPageRenderer({ highlight: slowHighlight, diagram: slowDiagram }),
    held,
    takeCalls: () => calls.splice(0),
  };
}

// Holds calls until released; once released, calls answer at once until held again.
function holder() {
  let open = false;
  const waiting = [];
  return {
    run(work) {
      if (open) return work();
      return new Promise((resolve, reject) => waiting.push(() => work().then(resolve, reject)));
    },
    hold() {
      open = false;
    },
    release() {
      open = true;
      for (const answer of waiting.splice(0)) answer();
    },
  };
}

async function settled(work) {
  try {
    return { value: await work() };
  } catch (error) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}

async function documentEntries(run, source, title, colors) {
  const entries = [];
  const add = (label, value) => entries.push([label, value]);
  const first = await settled(() => run.pages(source, title, colors));
  add("page, first render", first);
  add("calls, first render", run.takeCalls());
  add("page, second render", await settled(() => run.pages(source, title, colors)));
  add("calls, second render", run.takeCalls());

  const parts = await settled(() => run.parts(source, title, colors));
  add("parts", parts.value?.record ?? parts);
  add("parts, page", parts.value?.page ?? null);
  add("parts, later", parts.value ? await Promise.all(parts.value.later) : null);
  add("calls, parts", run.takeCalls());

  const waits = { highlightWait: 0, diagramWait: 0 };
  run.held.hold();
  const slow = await settled(() => run.slow(source, title, colors, waits));
  add("waits of 0, parts", slow.value?.record ?? slow);
  add("waits of 0, page", slow.value?.page ?? null);
  add("waits of 0, calls before the answers", run.takeCalls());
  run.held.release();
  add("waits of 0, later", slow.value ? await Promise.all(slow.value.later) : null);
  const again = await settled(() => run.slow(source, title, colors, waits));
  add("waits of 0, next render's parts", again.value?.record ?? again);
  add("waits of 0, next render's page", again.value?.page ?? null);
  add("waits of 0, calls after the answers", run.takeCalls());
  return { entries, parts: parts.value ?? null };
}

// The page script of one build in JSDOM: installed on the chain's first page, then patched or reloaded per edit.
function pageEntries(api, rendered) {
  const entries = [];
  const add = (label, value) => entries.push([label, value]);
  let generation = 1;
  let dom = null;
  const load = (page) => {
    dom = new JSDOM(api.page.stamped(page.page, generation), { runScripts: "outside-only" });
    stubLayout(dom.window);
    add("install answers", plain(dom.window.eval(api.page.install)));
  };
  rendered.forEach((page, index) => {
    const step = index === 0 ? "first page" : `edit ${index}`;
    if (page === null) {
      dom = null;
      add(`${step}: not rendered`, true);
      return;
    }
    const shown = index > 0 ? rendered[index - 1] : null;
    if (shown === null || dom === null) load(page);
    else {
      const planned = api.planUpdate(shown, page);
      add(`${step}: plan`, planned.record);
      if (planned.record.kind === "patch") {
        const applied = plain(dom.window.eval(api.page.patch(planned, generation, generation + 1)));
        add(`${step}: patch answers`, applied);
        if (applied === true) generation += 1;
        else {
          generation += 1;
          load(page);
        }
      } else {
        generation += 1;
        load(page);
      }
    }
    add(`${step}: page`, pageState(api, dom.window, page.record.endLine));
  });
  return entries;
}

function pageState(api, window, endLine) {
  const { document } = window;
  const evaluate = (script) => plain(window.eval(script));
  const scrolls = [1, Math.ceil(endLine / 2), endLine + 3].map((line) => ({
    line,
    answers: evaluate(api.page.scrollToLine(line)),
    scrollY: window.scrollY,
    topLine: evaluate(api.page.topLine),
  }));
  return {
    main: document.querySelector("main")?.innerHTML ?? null,
    outline: document.getElementById("tmr.outline")?.outerHTML ?? null,
    generation: evaluate(api.page.generation),
    marks: api.page.readMarks(evaluate(api.page.marks)),
    topLine: evaluate(api.page.topLine),
    scrolls,
  };
}

// Yields, per chain and colour scheme, the entries of each build; compare.js stops at the first that differ.
async function* compareChains(runs, chains, colorsOf) {
  for (const chain of chains) {
    const title = chain.name.endsWith(".md") ? path.basename(chain.name) : "doc.md";
    for (const scheme of SCHEMES) {
      const colors = colorsOf(scheme);
      const perBuild = [];
      for (const run of runs) {
        const entries = [];
        const rendered = [];
        for (const [index, source] of chain.docs.entries()) {
          const { entries: own, parts } = await documentEntries(run, source, title, colors);
          const prefix = chain.docs.length > 1 ? (index === 0 ? "first page, " : `edit ${index}, `) : "";
          entries.push(...own.map(([label, value]) => [prefix + label, value]));
          rendered.push(parts);
        }
        entries.push(...pageEntries(run.api, rendered).map(([label, value]) => [`page script, ${label}`, value]));
        perBuild.push(entries);
      }
      yield { where: `${chain.name} (${scheme})`, builds: perBuild };
    }
  }
}

module.exports = { compareChains, rendererRun };
