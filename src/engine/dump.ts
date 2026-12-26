// tmdr --dump-html <file>: the page the preview would first show, rendered with the light dump colours, with no
// highlighter and no diagrams and without waiting for either. main.ts runs it in the engine; scripts/dump-html-node.mjs
// runs the same function in Node, and the two outputs must be equal byte for byte.
import path from "node:path";

import { noticePage } from "../notice";
import { createRenderer } from "../render";
import type { Waits } from "../render";
import { readSource } from "../watched-file";
import { DUMP_COLORS, pageColors } from "./theme";

export const DUMP_WAITS: Waits = { highlightMs: 0, diagramMs: 0 };

export type Dumped = { kind: "page"; html: string } | { kind: "notice"; html: string };

export async function dumpHtml(file: string): Promise<Dumped> {
  const colors = pageColors(DUMP_COLORS);
  const read = await readSource(file);
  if (read.kind === "notice") return { kind: "notice", html: noticePage(file, read.notice.reason, colors) };
  // The highlighter is off: every code block stays plain, as when the lexer cannot start.
  const render = createRenderer({ highlight: async (codes) => codes.map(() => null) });
  return { kind: "page", html: await render(read.source, path.basename(file), colors, { waits: DUMP_WAITS }) };
}
