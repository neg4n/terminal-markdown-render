import { CURRENT_SECTION_CLASS, TRAIL_CLASS } from "./page-ids";
import type { PageColors } from "./render";

const BODY_FONT = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
const MONO_FONT = `ui-monospace, SFMono-Regular, Menlo, monospace`;
const TEXT_WIDTH = 860;
const SIDE_PADDING = 36;
const HEADER_GAP = 50;
// A browser drops a rule whose selector list holds a pseudo-class it does not know, so each way of naming the current
// outline entry gets rules of its own.
const CURRENT_ENTRY = [":target-current", `.${CURRENT_SECTION_CLASS}`];

export function stylesheet(colors: PageColors): string {
  const { bg, fg, muted, accent, hairline, field, red, green, yellow, magenta, cyan, scheme } = colors;
  const otherScheme = scheme === "dark" ? "light" : "dark";
  return `
  :root { color-scheme: ${scheme}; }
  html, body { margin: 0; background: ${bg}; color: ${fg}; }
  html.${TRAIL_CLASS} { scroll-padding-top: ${HEADER_GAP}px; }
  body { font: 15px/1.6 ${BODY_FONT}; }
  main { max-width: ${TEXT_WIDTH}px; padding: 28px ${SIDE_PADDING}px 64px; }
  .page-header { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; min-height: 48px; padding-right: 4px; background: ${bg}; border-bottom: 1px solid ${hairline}; }
  html:not(.${TRAIL_CLASS}) .page-header { align-items: flex-start; height: 0; min-height: 0; border: 0; } html:not(.${TRAIL_CLASS}) .tabs { display: none; }
  html:not(.${TRAIL_CLASS}) .outline-toggle { margin-top: 10px; }
  .tabs { flex: 1 1 auto; min-width: 0; align-self: stretch; display: flex; padding: 0 8px; }
  .tabs > ul { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 8px; margin: 0; padding: 0; list-style: none; }
  .tabs li + li { margin-top: 0; } .tabs > ul > li { flex: none; } .tabs > ul > li:only-child { flex: 0 1 auto; min-width: 0; }
  .tab { position: relative; display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 8px; border-radius: 6px; font: 14px/20px ${BODY_FONT}; white-space: nowrap; }
  .tab > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .tab, .tab[href] { color: ${fg}; } .tab[href]:hover { background: ${field}; text-decoration: none; } .tab.ahead { color: ${muted}; }
  .tab svg { flex: none; fill: ${muted}; }
  .tab[aria-current] { font-weight: 600; }
  .tab[aria-current]::after { content: ""; position: absolute; inset: auto 0 -9px; height: 2px; background: ${accent}; }
  .more { flex: none; display: flex; align-items: center; } .tabs:not(:has(.more-menu li)) .more { position: absolute; visibility: hidden; }
  .more-divider { width: 0; height: 24px; margin: 0 4px; border-left: 1px solid ${hairline}; }
  .more-toggle { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 12px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: ${fg}; font: 14px/1.5 ${BODY_FONT}; cursor: pointer; anchor-name: --tmr-more; }
  .more-toggle:hover, .more-toggle:focus-visible, .more:has(.more-menu:popover-open) .more-toggle { background: ${field}; } .more-toggle svg { flex: none; margin-right: -4px; fill: ${muted}; }
  .more-menu { position-anchor: --tmr-more; position-try-fallbacks: flip-inline; inset: auto; top: anchor(bottom); left: anchor(left); margin: 4px 0 0; padding: 8px; min-width: 192px; max-width: min(400px, calc(100vw - 16px)); max-height: calc(100vh - 66px); overflow-y: auto; background: ${bg}; color: ${fg}; border: 1px solid ${hairline}; border-radius: 12px; }
  .more-menu ul { list-style: none; margin: 0; padding: 0; } .more-menu .tab { height: auto; padding: 6px 8px; } .more-menu .tab svg { display: none; }
  @media (width < 48rem) { .tab svg { display: none; } }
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
  main a[href] { text-decoration: underline; }
  code, pre { font: 13px/1.5 ${MONO_FONT}; }
  code { background: ${field}; padding: 0.1em 0.35em; border-radius: 4px; }
  pre { background: ${field}; padding: 12px 14px; border-radius: 6px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  .code-block { position: relative; margin: 0 0 1em; } .code-block > pre { margin: 0; }
  .drawing code { animation: undrawn 0s 1s both; } @keyframes undrawn { from { visibility: hidden; } }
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
  .outline-toggle { flex: none; display: flex; align-items: center; height: 28px; margin-left: auto; padding: 0 8px; border: 0; border-radius: 6px; background: ${bg}; color: ${muted}; cursor: pointer; anchor-name: --tmr-outline; }
  .outline-toggle:hover, .outline-toggle:focus-visible { background: ${field}; color: ${fg}; } .outline-toggle svg { fill: currentColor; }
  .page-header:not(:has(.outline li + li)) .outline-toggle { display: none; }
  .outline { position-anchor: --tmr-outline; inset: auto; top: anchor(bottom); right: anchor(right); margin: 4px 0 0; padding: 8px; min-width: 256px; max-width: min(400px, calc(100vw - 16px)); max-height: calc(100vh - 66px); overflow-y: auto; background: ${bg}; color: ${fg}; border: 1px solid ${hairline}; border-radius: 12px; font: 14px/20px ${BODY_FONT}; }
  .outline-filter { display: flex; align-items: center; gap: 8px; box-sizing: border-box; height: 32px; margin-bottom: 8px; padding: 0 12px; border: 1px solid ${hairline}; border-radius: 6px; background: ${bg}; color: ${muted}; cursor: text; }
  .outline-filter:focus-within { border-color: ${accent}; box-shadow: inset 0 0 0 1px ${accent}; } .outline-filter svg { flex: none; fill: currentColor; }
  .outline-filter input { flex: 1; min-width: 0; margin: 0; padding: 0; border: 0; outline: 0; background: transparent; color: ${fg}; font: 14px/20px ${BODY_FONT}; }
  .outline-filter input::placeholder { color: ${muted}; }
  .outline:not(:has(li:nth-child(8))) .outline-filter { display: none; }
  .outline ul { scroll-target-group: auto; list-style: none; margin: 0; padding: 0; } .outline li { position: relative; } .outline li + li { margin-top: 0; }
  .outline a[href] { display: block; padding: 6px 8px; border-radius: 6px; color: ${fg}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .outline a[href]:hover { background: ${field}; text-decoration: none; }
${CURRENT_ENTRY.map(
  (current) =>
    `  .outline a[href]${current} { background: ${field}; text-decoration: none; font-weight: 600; }
  .outline li:has(> a${current})::before { content: ""; position: absolute; left: -8px; top: calc(50% - 12px); width: 4px; height: 24px; border-radius: 6px; background: ${accent}; }
`,
).join("")}  .outline-level-2 a[href] { padding-left: 24px; } .outline-level-3 a[href] { padding-left: 40px; } .outline-level-4 a[href] { padding-left: 56px; }
  .outline-level-5 a[href] { padding-left: 72px; } .outline-level-6 a[href] { padding-left: 88px; }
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
