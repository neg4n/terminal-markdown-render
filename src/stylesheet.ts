import type { PageColors } from "./render";

const BODY_FONT = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
const MONO_FONT = `ui-monospace, SFMono-Regular, Menlo, monospace`;

export function stylesheet(colors: PageColors): string {
  const { bg, fg, muted, accent, hairline, field, red, green, yellow, magenta, cyan, scheme } = colors;
  const otherScheme = scheme === "dark" ? "light" : "dark";
  return `
  :root { color-scheme: ${scheme}; }
  html, body { margin: 0; background: ${bg}; color: ${fg}; }
  body { font: 15px/1.6 ${BODY_FONT}; padding: 28px 36px 64px; max-width: 860px; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.5em 0 0.5em; font-weight: 600; }
  h1 { font-size: 1.8em; padding-bottom: 0.3em; border-bottom: 1px solid ${hairline}; }
  h2 { font-size: 1.35em; padding-bottom: 0.25em; border-bottom: 1px solid ${hairline}; }
  h3 { font-size: 1.1em; } h4, h5, h6 { font-size: 1em; } h6 { color: ${muted}; }
  h1, h2, h3, h4, h5, h6 { position: relative; }
  .anchor[href] { position: absolute; left: -24px; top: 0; width: 24px; height: 1.25em; display: flex; align-items: center; opacity: 0; color: ${fg}; }
  .anchor svg { fill: currentColor; }
  h1:hover > .anchor, h2:hover > .anchor, h3:hover > .anchor, h4:hover > .anchor, h5:hover > .anchor, h6:hover > .anchor, .anchor:focus-visible { opacity: 1; }
  main > :first-child { margin-top: 0; }
  p, ul, ol, pre, table, blockquote, .markdown-alert { margin: 0 0 1em; }
  ul, ol { padding-left: 2em; } ol ol { list-style-type: lower-roman; } ol ol ol { list-style-type: lower-alpha; }
  li + li { margin-top: 0.25em; } li > ul, li > ol { margin: 0.25em 0 0; }
  dl { margin: 0 0 1em; } dt { font-weight: 600; font-style: italic; margin-top: 1em; } dd { margin: 0 0 1em; padding-left: 1em; }
  details { margin: 0 0 1em; } summary { cursor: pointer; } details[open] > summary { margin-bottom: 0.5em; }
  kbd { font: 12px/1 ${MONO_FONT}; padding: 3px 5px; border: 1px solid ${hairline}; border-bottom-width: 2px; border-radius: 4px; background: ${field}; }
  mark { background: ${yellow}; color: ${bg}; }
  li:has(> input[type="checkbox"]), li:has(> p > input[type="checkbox"]) { list-style: none; }
  li > input[type="checkbox"], li > p > input[type="checkbox"] { margin: 0 0.4em 0 -1.3em; }
  a[href] { color: ${accent}; text-decoration: none; } a[href]:hover { text-decoration: underline; }
  code, pre { font: 13px/1.5 ${MONO_FONT}; }
  code { background: ${field}; padding: 0.1em 0.35em; border-radius: 4px; }
  pre { background: ${field}; padding: 12px 14px; border-radius: 6px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  .code-block { position: relative; margin: 0 0 1em; } .code-block > pre { margin: 0; }
  .copy[href] { position: absolute; top: 6px; right: 6px; display: flex; padding: 6px; border: 1px solid ${hairline}; border-radius: 6px; background: ${field}; color: ${muted}; opacity: 0; }
  .copy[href]:hover { color: ${fg}; text-decoration: none; }
  .copy svg { fill: currentColor; } .copy .copied-icon, .copy.copied .copy-icon { display: none; }
  .copy.copied .copied-icon { display: flex; } .copy.copied[href] { color: ${green}; }
  .code-block:hover > .copy, .copy:focus-visible, .copy.copied { opacity: 1; }
  blockquote { color: ${muted}; border-left: 3px solid ${hairline}; margin-left: 0; padding-left: 14px; }
  hr { border: 0; border-top: 1px solid ${hairline}; margin: 2em 0; }
  table { border-collapse: collapse; display: block; max-width: 100%; overflow-x: auto; }
  th, td { border: 1px solid ${hairline}; padding: 6px 12px; }
  th { font-weight: 600; } tr:nth-child(2n) td { background: ${field}; }
  img { max-width: 100%; height: auto; }
  main > img { display: block; margin: 0 0 1em; }
  .mermaid { margin: 0 0 1em; text-align: center; } .mermaid img { max-width: 100%; height: auto; }
  .math-block { margin: 0 0 1em; overflow-x: auto; overflow-y: hidden; }
  .katex-display { overflow-x: auto; overflow-y: hidden; } .math-block > .katex-display { margin: 0; }
  img[src$="#gh-${otherScheme}-mode-only"] { display: none; }
  img[align="left"] { margin-right: 1em; } img[align="right"] { margin-left: 1em; }
  .outline-toggle { position: fixed; top: 8px; right: 8px; display: flex; padding: 6px; border: 1px solid ${hairline}; border-radius: 6px; background: ${field}; color: ${muted}; cursor: pointer; }
  .outline-toggle:hover, .outline-toggle:focus-visible { color: ${fg}; } .outline-toggle svg { fill: currentColor; }
  .outline { position: fixed; inset: 44px 8px auto auto; margin: 0; padding: 6px 0; max-width: min(360px, calc(100vw - 16px)); max-height: calc(100vh - 60px); overflow-y: auto; background: ${bg}; color: ${fg}; border: 1px solid ${hairline}; border-radius: 6px; font-size: 14px; }
  .outline ul { list-style: none; margin: 0; padding: 0; } .outline li + li { margin-top: 0; }
  .outline a[href] { display: block; padding: 3px 12px; color: ${fg}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .outline a[href]:hover { background: ${field}; text-decoration: none; }
  .outline-level-1 a[href] { padding-left: 28px; } .outline-level-2 a[href] { padding-left: 44px; } .outline-level-3 a[href] { padding-left: 60px; }
  .outline-level-4 a[href] { padding-left: 76px; } .outline-level-5 a[href] { padding-left: 92px; }
  .footnotes { font-size: 0.85em; color: ${muted}; border-top: 1px solid ${hairline}; margin-top: 2em; padding-top: 1em; }
  .sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  .markdown-alert { border-left: 3px solid var(--alert); padding: 2px 0 2px 14px; }
  .markdown-alert-title { display: flex; align-items: center; gap: 8px; color: var(--alert); font-weight: 600; margin-bottom: 0.4em; }
  .markdown-alert-icon { display: flex; } .markdown-alert-icon svg { fill: currentColor; }
  .markdown-alert-content > :first-child { margin-top: 0; } .markdown-alert-content > :last-child { margin-bottom: 0; }
  .markdown-alert-note { --alert: ${accent}; } .markdown-alert-tip { --alert: ${green}; }
  .markdown-alert-important { --alert: ${magenta}; } .markdown-alert-warning { --alert: ${yellow}; }
  .markdown-alert-caution { --alert: ${red}; }
  .t-comment { color: ${muted}; font-style: italic; } .t-string { color: ${green}; }
  .t-number, .t-constant { color: ${yellow}; } .t-keyword { color: ${magenta}; }
  .t-type { color: ${cyan}; } .t-function { color: ${accent}; }
  .t-inserted { color: ${green}; } .t-deleted { color: ${red}; } .t-hunk { color: ${cyan}; } .t-meta { color: ${muted}; }
`;
}
