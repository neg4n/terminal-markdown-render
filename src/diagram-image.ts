const NAME = /[^\s"'>/=]+/.source;
const VALUE = /"[^"]*"|'[^']*'/.source;

function attribute(name: string, value: string): string {
  return String.raw`\s+${name}\s*=\s*${value}`;
}

const SVG_ROOT = new RegExp(String.raw`^<svg((?:${attribute(NAME, `(?:${VALUE})`)})*)\s*(\/?)>`);
const ATTRIBUTE = new RegExp(attribute(`(${NAME})`, `(${VALUE})`), "g");

export function diagramImage(svg: string): string | null {
  const root = SVG_ROOT.exec(svg);
  if (!root) return null;
  const sizedRootTag = sizedRoot(root[1] ?? "", root[2] ?? "");
  if (sizedRootTag === null) return null;
  const sized = sizedRootTag + svg.slice(root[0].length);
  return `<img alt="Mermaid diagram" src="data:image/svg+xml;base64,${utf8Base64(sized)}">`;
}

// btoa over the UTF-8 bytes, in slices small enough for String.fromCharCode's argument list, so this runs in Node and
// in the engine's WebKit view alike.
function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

// Mermaid gives the root `width="100%"` and a max-width style, which as an image has no size of its own.
function sizedRoot(attributes: string, selfClosing: string): string | null {
  const parsed = [...attributes.matchAll(ATTRIBUTE)].map(([written, name, value]) => ({ written, name, value }));
  const viewBox = parsed.find(({ name }) => name === "viewBox")?.value;
  if (viewBox === undefined) return `<svg${attributes}${selfClosing}>`;
  const size = viewBoxSize(viewBox.replace(/^["']|["']$/g, ""));
  if (size === null) return null;
  const kept = parsed
    .filter(({ name }) => name !== "width" && name !== "height")
    .map(({ written }) => written)
    .join("");
  return `<svg${kept} width="${size.width}" height="${size.height}"${selfClosing}>`;
}

// Number() alone would also read "0x10", "Infinity" and "" (as 0).
const SVG_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function svgNumber(written: string): number | null {
  return SVG_NUMBER.test(written) ? Number(written) : null;
}

function viewBoxSize(viewBox: string): { width: number; height: number } | null {
  const numbers = viewBox.trim().split(/[\s,]+/).map(svgNumber);
  if (numbers.length !== 4 || !numbers.every((number) => number !== null)) return null;
  const [, , width, height] = numbers;
  if (width === undefined || height === undefined) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}
