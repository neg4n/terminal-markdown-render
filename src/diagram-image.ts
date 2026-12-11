// The root <svg> start tag, attribute by attribute, so a `>` inside a quoted value does not end it.
const SVG_ROOT = /^<svg((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/;
const ATTRIBUTE = /\s+([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

// The element that shows a diagram's SVG as an image, or null when the string is not an SVG document. An SVG shown
// as an image runs no links, loads nothing and cannot style the page.
export function diagramImage(svg: string): string | null {
  const root = SVG_ROOT.exec(svg);
  if (!root) return null;
  const sized = sizedRoot(root[1] ?? "", root[2] ?? "") + svg.slice(root[0].length);
  return `<img alt="Mermaid diagram" src="data:image/svg+xml;base64,${Buffer.from(sized, "utf8").toString("base64")}">`;
}

// Mermaid gives the root `width="100%"` and a max-width style, which as an image has no size of its own. The root
// gets the width and height of its viewBox instead; without a usable viewBox it stays as it is.
function sizedRoot(attributes: string, selfClosing: string): string {
  const parsed = [...attributes.matchAll(ATTRIBUTE)].map(([written, name, value]) => ({ written, name, value }));
  const viewBox = parsed.find(({ name }) => name === "viewBox")?.value;
  const size = viewBox === undefined ? null : viewBoxSize(viewBox.replace(/^["']|["']$/g, ""));
  if (size === null) return `<svg${attributes}${selfClosing}>`;
  const kept = parsed
    .filter(({ name }) => name !== "width" && name !== "height")
    .map(({ written }) => written)
    .join("");
  return `<svg${kept} width="${size.width}" height="${size.height}"${selfClosing}>`;
}

function viewBoxSize(viewBox: string): { width: number; height: number } | null {
  const numbers = viewBox.trim().split(/[\s,]+/).map(Number);
  const [, , width, height] = numbers;
  if (numbers.length !== 4 || width === undefined || height === undefined) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}
