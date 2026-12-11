// The root <svg> start tag, attribute by attribute, so a `>` inside a quoted value does not end it.
const SVG_ROOT = /^<svg((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/;
const ATTRIBUTE = /\s+([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

// The element that shows a diagram's SVG as an image, or null when the string is not an SVG document or its root's
// viewBox gives no size. An SVG shown as an image runs no links, loads nothing and cannot style the page.
export function diagramImage(svg: string): string | null {
  const root = SVG_ROOT.exec(svg);
  if (!root) return null;
  const sizedRootTag = sizedRoot(root[1] ?? "", root[2] ?? "");
  if (sizedRootTag === null) return null;
  const sized = sizedRootTag + svg.slice(root[0].length);
  return `<img alt="Mermaid diagram" src="data:image/svg+xml;base64,${Buffer.from(sized, "utf8").toString("base64")}">`;
}

// Mermaid gives the root `width="100%"` and a max-width style, which as an image has no size of its own. The root
// gets the width and height of its viewBox instead; without a viewBox it stays as it is. Null when the viewBox
// gives no size.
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

// A number as SVG writes it: an optional sign, digits with an optional fraction or a fraction alone, and an
// optional exponent. Number() would also read `0x10`, `Infinity` and an empty string.
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function viewBoxSize(viewBox: string): { width: number; height: number } | null {
  const written = viewBox.trim().split(/[\s,]+/);
  if (written.length !== 4 || !written.every((number) => DECIMAL.test(number))) return null;
  const [, , width, height] = written.map(Number);
  if (width === undefined || height === undefined) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}
