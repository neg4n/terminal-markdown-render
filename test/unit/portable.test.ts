// json-lines.ts and diagram-image.ts moved from Buffer to Uint8Array, TextDecoder and btoa, so they run in the engine's
// WebKit view as well; these check them against what Buffer gave.
import * as fc from "fast-check";
import { expect, it } from "vitest";

import { diagramImage } from "../../src/diagram-image";
import { readLines } from "../../src/json-lines";
import type { LineSource } from "../../src/json-lines";

function socket(): LineSource & { send(chunk: Uint8Array): void; destroyed: boolean } {
  const listeners: ((chunk: Uint8Array) => void)[] = [];
  const source = {
    destroyed: false,
    on(_event: "data", listener: (chunk: Uint8Array) => void) {
      listeners.push(listener);
    },
    destroy() {
      source.destroyed = true;
    },
    send(chunk: Uint8Array) {
      for (const listener of listeners) listener(chunk);
    },
  };
  return source;
}

it("cuts lines from chunks split anywhere, a character split between chunks too", () => {
  const line = fc.string({ unit: "grapheme", maxLength: 12 }).filter((text) => !text.includes("\n"));
  fc.assert(
    fc.property(fc.array(line, { maxLength: 6 }), fc.array(fc.nat(), { maxLength: 6 }), (lines, cuts) => {
      const bytes = new TextEncoder().encode(lines.map((text) => `${text}\n`).join(""));
      const at = [...new Set(cuts.map((cut) => cut % (bytes.length + 1)))].sort((a, b) => a - b);
      const source = socket();
      const heard: string[] = [];
      readLines(source, 1024, (text) => heard.push(text));
      let start = 0;
      for (const end of [...at, bytes.length]) {
        source.send(bytes.subarray(start, end));
        start = end;
      }
      expect(heard).toEqual(lines);
    }),
  );
});

it("cuts off a peer whose line is longer than the limit", () => {
  const source = socket();
  readLines(source, 4, () => {});
  source.send(new TextEncoder().encode("12345"));
  expect(source.destroyed).toBe(true);
});

it("embeds a diagram's SVG as the base64 of its UTF-8 bytes", () => {
  fc.assert(
    fc.property(fc.string({ unit: "grapheme", maxLength: 40 }), (text) => {
      const svg = `<svg viewBox="0 0 10 20"><text>${text}</text></svg>`;
      const sized = `<svg viewBox="0 0 10 20" width="10" height="20"><text>${text}</text></svg>`;
      expect(diagramImage(svg)).toBe(
        `<img alt="Mermaid diagram" src="data:image/svg+xml;base64,${Buffer.from(sized, "utf8").toString("base64")}">`,
      );
    }),
  );
});

it("embeds an SVG larger than one slice of bytes", () => {
  const svg = `<svg viewBox="0 0 1 1">${"ż".repeat(100_000)}</svg>`;
  const encoded = diagramImage(svg)?.match(/base64,([^"]+)/)?.[1] ?? "";
  expect(Buffer.from(encoded, "base64").toString("utf8")).toBe(svg.replace("<svg viewBox=\"0 0 1 1\">", '<svg viewBox="0 0 1 1" width="1" height="1">'));
});
