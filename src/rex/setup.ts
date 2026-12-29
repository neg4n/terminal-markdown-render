import path from "node:path";

// The entry for Rex's init.lua. Rex wants an absolute path to the program, and its server may not have the shell's PATH.
export function rexEntry(node: string, main = path.join(__dirname, "main.js")): string {
  return `-- Markdown preview block for Rex 1.1.0-preview.4 or later (experimental).
-- Paste this into Rex's init.lua, then run: rex config reload
rex.plugin{
  name = "tmdr",
  command = { ${luaString(node)}, ${luaString(main)} },
}
`;
}

function luaString(text: string): string {
  return `"${text.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n").replaceAll("\r", "\\r")}"`;
}
