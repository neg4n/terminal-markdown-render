import type { Span } from "./code-colours";
import { escapeHtml } from "./html";

interface Stretch {
  type: string;
  from: number;
  to: number;
}

export function paint(code: string, spans: readonly Span[]): string {
  const ending = code.endsWith("\n") ? "\n" : "";
  const body = code.slice(0, code.length - ending.length);
  return wrap(body, stretchesOf(code, body.length, spans)) + ending;
}

function stretchesOf(code: string, bodyLength: number, spans: readonly Span[]): Stretch[] {
  const stretches: Stretch[] = [];
  let cursor = 0;
  for (const { type, start, end } of spans) {
    if (!SPAN_TYPE.test(type) || !Number.isInteger(start) || !Number.isInteger(end)) continue;
    const from = Math.max(characterStart(code, start), cursor);
    const reach = characterStart(code, end);
    if (reach > code.length) continue;
    const to = Math.min(reach, bodyLength);
    if (to <= from) continue;
    if (type !== "plain") stretches.push({ type, from, to });
    cursor = to;
  }
  return stretches;
}

function wrap(body: string, stretches: readonly Stretch[]): string {
  const html: string[] = [];
  let cursor = 0;
  for (const { type, from, to } of stretches) {
    const text = escapeHtml(body.slice(from, to));
    html.push(escapeHtml(body.slice(cursor, from)), `<span class="t-${type}">`, text, "</span>");
    cursor = to;
  }
  html.push(escapeHtml(body.slice(cursor)));
  return html.join("");
}

const SPAN_TYPE = /^[a-z]+$/;

export function paintDiff(code: string): string {
  return code
    .split("\n")
    .map((line) => {
      const type = diffLineType(line);
      return type ? `<span class="t-${type}">${escapeHtml(line)}</span>` : escapeHtml(line);
    })
    .join("\n");
}

function diffLineType(line: string): string | undefined {
  if (/^(?:\+\+\+|---|diff |index )/.test(line)) return "meta";
  if (line.startsWith("+")) return "inserted";
  if (line.startsWith("-")) return "deleted";
  if (line.startsWith("@@")) return "hunk";
  return undefined;
}

function characterStart(code: string, offset: number): number {
  if (offset <= 0) return offset;
  const low = code.charCodeAt(offset);
  const high = code.charCodeAt(offset - 1);
  return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? offset - 1 : offset;
}
