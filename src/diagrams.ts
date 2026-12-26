import type { Diagram } from "./drawings";
import { hiddenWindow } from "./hidden-window";
import type { WindowPort } from "./hidden-window";
import { createTextSet } from "./lru";
import { TOO_SLOW_BUDGET } from "./queue";
import type { ColorScheme } from "./scheme";

export interface Diagrams extends Diagram {
  start(): void;
}

interface DiagramCall {
  code: string;
  scheme: ColorScheme;
}

const MAX_DIAGRAM_LENGTH = 50_000;
const START_UP_MS = 15_000;
const DRAW_MS = 10_000;

// window opens a page with Mermaid loaded as the global mermaid, and nothing else allowed to load.
export function createDiagrams(window: WindowPort): Diagrams {
  const tooSlow = createTextSet(TOO_SLOW_BUDGET);
  let drawn = 0;
  const drawer = hiddenWindow<DiagramCall, string | null>({
    says: { off: "Mermaid diagrams are off", timedOut: "a Mermaid diagram timed out" },
    doing: { startingUp: "starting the diagram window", calling: "drawing a diagram" },
    window,
    startUpMs: START_UP_MS,
    callMs: DRAW_MS,
    script: ({ code, scheme }) => {
      drawn += 1;
      return renderScript(code, scheme, `tmr-diagram-${drawn}`);
    },
    read: (svg) => (typeof svg === "string" ? svg : null),
    retriesTimedOutCall: false,
    lengthOf: ({ code }) => code.length,
    maxLength: MAX_DIAGRAM_LENGTH,
    skips: ({ code }) => tooSlow.has(code),
    timedOut: ({ code }) => tooSlow.add(code),
  });
  const diagram: Diagram = (code, scheme) => drawer.call({ code, scheme });
  return Object.assign(diagram, { start: drawer.start });
}

// Mermaid leaves elements in the page when it fails, so the page is emptied after every call. Mermaid's SVG is HTML
// markup; the page shows it as an image, which is read as XML, so it is parsed as HTML and written out again as XML.
function renderScript(code: string, scheme: ColorScheme, id: string): string {
  const theme = scheme === "dark" ? "dark" : "default";
  return `(async () => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: ${JSON.stringify(theme)} });
  try {
    const { svg } = await mermaid.render(${JSON.stringify(id)}, ${JSON.stringify(code)});
    const root = new DOMParser().parseFromString(svg, "text/html").body.firstElementChild;
    return root ? new XMLSerializer().serializeToString(root) : null;
  } catch {
    return null;
  } finally {
    document.body.replaceChildren();
  }
})()`;
}
