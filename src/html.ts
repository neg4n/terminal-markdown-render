const SPECIAL = /[&<>"']/;
const AMPERSAND = 38;
const LESS = 60;
const GREATER = 62;
const QUOTE = 34;
const APOSTROPHE = 39;

// Writes `&`, `<`, `>`, `"` and `'` as numeric character references. Text without any of them is returned as it is.
export function escapeHtml(text: string): string {
  const first = text.search(SPECIAL);
  if (first < 0) return text;
  let html = text.slice(0, first);
  let written = first;
  for (let index = first; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code !== AMPERSAND && code !== LESS && code !== GREATER && code !== QUOTE && code !== APOSTROPHE) continue;
    html += `${text.slice(written, index)}&#${code};`;
    written = index + 1;
  }
  return html + text.slice(written);
}
