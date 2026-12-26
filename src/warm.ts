import fs from "node:fs";

import { likelyNeeds } from "./code-fences";
import { MAX_MARKDOWN_BYTES, servingProblem } from "./notice";
import { decodeSource } from "./source";

export interface Startable {
  start(): void;
}

// The hidden windows take most of a second to start, so they start before the first render when the file is likely
// to need them.
export async function startWindowsFor(target: string, highlighter: Startable, diagrams: Startable): Promise<void> {
  if (await servingProblem(target, MAX_MARKDOWN_BYTES)) return;
  const needs = likelyNeeds(decodeSource(await fs.promises.readFile(target)));
  if (needs.highlight) highlighter.start();
  if (needs.diagram) diagrams.start();
}
