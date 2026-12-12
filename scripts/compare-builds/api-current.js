// Maps the build in the working tree to the records of api-baseline.js. A commit that changes a renderer signature,
// the fields of a patch, the answer of a page call or the text of a script changes this file with it.
const path = require("node:path");

module.exports = function currentApi(root) {
  const dist = (name) => require(path.join(root, "dist", name));
  const render = dist("render.js");
  const { joinParts } = dist("page-parts.js");
  const { planUpdate } = dist("plan.js");
  const script = dist("page-script.js");
  const page = script.TOP_LINE.slice(0, -".topLine()".length);

  const partsRecord = (parts) => {
    const { shell, outline, later } = parts;
    return parts.kind === "patchable"
      ? {
          patchable: true,
          shell,
          blocks: parts.blocks,
          notes: parts.tail.html,
          endLine: parts.tail.line,
          outline,
          later: later.length,
        }
      : { patchable: false, shell, whole: parts.html, endLine: parts.endLine, outline, later: later.length };
  };

  const canonicalScript = (text) => {
    if (text === script.INSTALL) return { call: "install" };
    if (text === script.GENERATION) return { call: "generation" };
    if (text === script.TOP_LINE) return { call: "topLine" };
    if (text === script.MARKS) return { call: "marks" };
    const scroll = /^(\d+)$/.exec(between(text, `${page}.scrollToLine(`, ")"));
    if (scroll) return { call: "scrollToLine", line: Number(scroll[1]) };
    const patch = between(text, `${page}.patch(`, ")");
    if (patch !== "") {
      const { generation, nextGeneration, ...fields } = JSON.parse(patch);
      return { call: "patch", patch: baselinePatch(fields), generation, next: nextGeneration };
    }
    return { call: "other", text };
  };

  return {
    createRenderer: ({ highlight, diagram }) => render.createRenderer({ highlight, diagram }),
    createPageRenderer({ highlight, diagram }) {
      const renderParts = render.createPageRenderer({ highlight, diagram });
      return async (source, title, colors, waits) => {
        const parts = await renderParts(source, title, colors, {
          waits: waits && { highlightMs: waits.highlightWait, diagramMs: waits.diagramWait },
        });
        const later = parts.later.map((late) => late.then(({ cached }) => cached));
        return { parts, record: partsRecord(parts), page: joinParts(parts), later };
      };
    },
    planUpdate(shown, next) {
      const plan = planUpdate(shown.parts, next.parts);
      return {
        plan,
        record: plan.kind === "reload" ? { kind: "reload" } : { kind: "patch", patch: baselinePatch(plan.patch) },
      };
    },
    page: {
      stamped: (html, generation) => html.replace("<head>", () => `<head>${script.generationMeta(generation)}`),
      install: script.INSTALL,
      generation: script.GENERATION,
      topLine: script.TOP_LINE,
      marks: script.MARKS,
      scrollToLine: script.scrollToLine,
      patch: ({ plan }, generation, next) => script.applyPatch(plan.patch, generation, next),
      readMarks: (marks) => marks.map(({ line, top, hidesNext }) => ({ line, top, hides: hidesNext })),
    },
    canonicalScript,
    canonicalAnswer(call, value) {
      if (call.call === "marks" && Array.isArray(value)) return this.page.readMarks(value);
      return value;
    },
    windows() {
      const highlighter = dist("highlight.js").createHighlighter;
      const { createDiagrams } = dist("diagrams.js");
      // The baseline answers [] for a code it did not lex; this build answers null. The trace only calls then() on an
      // answer, and this then() maps it in the same microtask, so the trace's order is not moved by a tick.
      const createHighlighter = () => {
        const highlight = highlighter();
        const lexed = (codes, signal) => {
          const answer = highlight(codes, signal);
          return {
            then: (onAnswer, onError) => answer.then((lists) => onAnswer(lists.map((spans) => spans ?? [])), onError),
          };
        };
        return Object.assign(lexed, { start: highlight.start });
      };
      return { createHighlighter, createDiagrams, canonicalScript: (text) => text };
    },
  };
};

// The baseline's names for the fields of a patch.
function baselinePatch(patch) {
  return {
    before: patch.shownLines,
    notes: patch.shownHasNotes,
    from: patch.firstBlock,
    remove: patch.removedBlocks,
    html: patch.blocksHtml,
    lines: patch.nextLines,
    tail: patch.notesHtml,
    outline: patch.outlineHtml,
  };
}

function between(text, start, end) {
  return text.startsWith(start) && text.endsWith(end) ? text.slice(start.length, -end.length) : "";
}
