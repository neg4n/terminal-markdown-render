const VOID = new Set(["br", "hr", "img", "source", "wbr", "input"]);

function tagNames(allowedElements) {
  return [...allowedElements, "main", "nav", "template", "select", "button", "form", "table", "x-y"];
}

function soup(next, names, length, nested) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const open = [];
  let html = "";
  for (let index = 0; index < length; index++) {
    const roll = next();
    if (roll < 0.35) {
      const name = pick(names);
      html += `<${name}>`;
      if (!VOID.has(name)) open.push(name);
    } else if (roll < 0.6 && !nested) html += `</${pick(names)}>`;
    else if (roll < 0.6) html += open.length > 0 ? `</${open.pop()}>` : "x";
    else if (roll < 0.75 && !nested) html += pick(["~~", "*", "**", "_", "`"]);
    else html += pick(["x", " y ", "it's", "[z](u)"]);
  }
  if (nested) html += open.reverse().map((name) => `</${name}>`).join("");
  return html;
}

function tagSoupDocument(next, allowedElements) {
  const names = tagNames(allowedElements);
  const blocks = ["# Start", "## Next"];
  const count = 2 + Math.floor(next() * 6);
  const nested = next() < 0.4;
  const inline = () => soup(next, names, 1 + Math.floor(next() * 8), nested);
  for (let index = 0; index < count; index++) {
    const kind = Math.floor(next() * 12);
    if (kind === 0) blocks.push(`## Heading ${inline()}`);
    else if (kind === 1) blocks.push(`Some ${inline()} text[^n${index}]`);
    else if (kind === 2) blocks.push(`- item ${inline()}\n  - nested ${inline()}\n- next`);
    else if (kind === 3) blocks.push(`> quoted ${inline()}`);
    else if (kind === 4) blocks.push(`> [!NOTE]\n> alert ${inline()}`);
    else if (kind === 5) blocks.push(`| a | b |\n|---|---|\n| ${inline()} | ${inline()} |`);
    else if (kind === 6) blocks.push(`See [the ${inline()} link](x.md) and ~~struck ${inline()}~~ and *em ${inline()}*`);
    else if (kind === 7) blocks.push(`- item\n\n  <div>${inline()}`);
    else if (kind === 8) blocks.push(`[^n${index}]: note ${inline()}`);
    else blocks.push(`<div>${soup(next, names, 1 + Math.floor(next() * 10), nested)}${nested ? "</div>" : ""}`);
  }
  return `${blocks.join("\n\n")}\n\nlast[^n1]\n`;
}

module.exports = { tagSoupDocument };
