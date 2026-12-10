/*
 * marked-github-markdown-alerts 1.0.0, https://github.com/neg4n/marked-github-markdown-alerts
 * Copied from src/index.ts without changes. Embedded because the package is not on npm yet.
 * When it is, delete this file and depend on the package.
 *
 * MIT License
 *
 * Copyright (c) Igor Klepacki (neg4n) 2025
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import type { MarkedExtension, Token, Tokens } from 'marked'

type HtmlElement =
  | 'html'
  | 'head'
  | 'body'
  | 'base'
  | 'link'
  | 'meta'
  | 'style'
  | 'title'
  | 'address'
  | 'article'
  | 'aside'
  | 'footer'
  | 'header'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'hgroup'
  | 'main'
  | 'nav'
  | 'section'
  | 'search'
  | 'blockquote'
  | 'dd'
  | 'div'
  | 'dl'
  | 'dt'
  | 'figcaption'
  | 'figure'
  | 'hr'
  | 'li'
  | 'menu'
  | 'ol'
  | 'p'
  | 'pre'
  | 'ul'
  | 'a'
  | 'abbr'
  | 'b'
  | 'bdi'
  | 'bdo'
  | 'br'
  | 'cite'
  | 'code'
  | 'data'
  | 'dfn'
  | 'em'
  | 'i'
  | 'kbd'
  | 'mark'
  | 'q'
  | 'rp'
  | 'rt'
  | 'ruby'
  | 's'
  | 'samp'
  | 'small'
  | 'span'
  | 'strong'
  | 'sub'
  | 'sup'
  | 'time'
  | 'u'
  | 'var'
  | 'wbr'
  | 'area'
  | 'audio'
  | 'img'
  | 'map'
  | 'track'
  | 'video'
  | 'embed'
  | 'iframe'
  | 'object'
  | 'picture'
  | 'source'
  | 'svg'
  | 'math'
  | 'canvas'
  | 'noscript'
  | 'script'
  | 'del'
  | 'ins'
  | 'caption'
  | 'col'
  | 'colgroup'
  | 'table'
  | 'tbody'
  | 'td'
  | 'tfoot'
  | 'th'
  | 'thead'
  | 'tr'
  | 'button'
  | 'datalist'
  | 'fieldset'
  | 'form'
  | 'input'
  | 'label'
  | 'legend'
  | 'meter'
  | 'optgroup'
  | 'option'
  | 'output'
  | 'progress'
  | 'select'
  | 'textarea'
  | 'details'
  | 'dialog'
  | 'summary'
  | 'slot'
  | 'template'

export interface AlertConfig {
  /** Inserted into the icon element as given. Pass only HTML you trust. */
  iconElementHtml: string
  tags: {
    container: HtmlElement
    icon: HtmlElement
    title: HtmlElement
    content: HtmlElement
  }
  classNames: {
    container: string
    icon: string
    title: string
    content: string
  }
}

type PartialDeep<T> = {
  [Key in keyof T]?: T[Key] extends object ? PartialDeep<T[Key]> : T[Key]
}

const ALERT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const

type AlertKind = (typeof ALERT_KINDS)[number]

export type AlertsConfig = Partial<Record<AlertKind, PartialDeep<AlertConfig>>>

export interface MarkedGitHubAlertsOptions {
  /** Applies to every alert type. Merges over the built-in defaults. */
  defaultConfig?: PartialDeep<AlertConfig>
  /** Applies to one alert type. Merges over `defaultConfig`. */
  alerts?: AlertsConfig
}

const ALERT_TOKEN_TYPE = 'githubAlert'

/** The token that replaces a blockquote recognized as an alert. */
interface GitHubAlertToken {
  type: typeof ALERT_TOKEN_TYPE
  raw: string
  kind: AlertKind
  /** Inline tokens of the custom title. Empty when the alert uses its default title. */
  titleTokens: Token[]
  /** The blockquote's block tokens without the marker line. */
  tokens: Token[]
}

const DEFAULT_TITLES: Record<AlertKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}

const DEFAULT_CONFIG: AlertConfig = {
  iconElementHtml: '',
  tags: {
    container: 'div',
    icon: 'span',
    title: 'div',
    content: 'div',
  },
  classNames: {
    container: 'markdown-alert',
    icon: 'markdown-alert-icon',
    title: 'markdown-alert-title',
    content: 'markdown-alert-content',
  },
}

// `[!TYPE]` at the start of the first line, followed by whitespace or the end of the line.
// marked keeps the whitespace between `>` and the marker beyond the first space,
// which Markdown strips from the start of a paragraph.
const MARKER_LINE = /^[ \t]*\[!(?<type>[A-Z]+)\](?=[ \t\n]|$)/u

// The marker with the whitespace around it, at the start of the first inline token.
const MARKER_PREFIX = /^[ \t]*\[![A-Z]+\][ \t]*/u

function mergeTags(
  base: AlertConfig['tags'],
  override: PartialDeep<AlertConfig>['tags']
): AlertConfig['tags'] {
  return {
    container: override?.container ?? base.container,
    icon: override?.icon ?? base.icon,
    title: override?.title ?? base.title,
    content: override?.content ?? base.content,
  }
}

function mergeClassNames(
  base: AlertConfig['classNames'],
  override: PartialDeep<AlertConfig>['classNames']
): AlertConfig['classNames'] {
  return {
    container: override?.container ?? base.container,
    icon: override?.icon ?? base.icon,
    title: override?.title ?? base.title,
    content: override?.content ?? base.content,
  }
}

function mergeConfig(
  base: AlertConfig,
  override: PartialDeep<AlertConfig> | undefined
): AlertConfig {
  return {
    iconElementHtml: override?.iconElementHtml ?? base.iconElementHtml,
    tags: mergeTags(base.tags, override?.tags),
    classNames: mergeClassNames(base.classNames, override?.classNames),
  }
}

function firstLine(value: string): string {
  return value.replace(/\n[\s\S]*/u, '')
}

function afterFirstLine(value: string): string {
  return value.replace(/^[^\n]*\n?/u, '')
}

/**
 * Cuts a paragraph's inline tokens at the end of the first line. Returns
 * `undefined` when markup that starts on the first line continues on the next
 * line, because the line cannot be cut out of that markup.
 */
function cutFirstLine(tokens: Token[]): { line: Token[]; rest: Token[] } | undefined {
  for (const [index, token] of tokens.entries()) {
    if (!token.raw.includes('\n')) {
      continue
    }
    const before = tokens.slice(0, index)
    const after = tokens.slice(index + 1)
    if (token.type === 'br') {
      return { line: before, rest: after }
    }
    if (token.type === 'text') {
      // Older marked versions store `text` HTML-escaped, so `raw` and `text` can
      // differ in length. Each is cut on its own; escaping keeps newlines.
      const head = { ...token, raw: firstLine(token.raw), text: firstLine(token.text) }
      const tail = { ...token, raw: afterFirstLine(token.raw), text: afterFirstLine(token.text) }
      return { line: [...before, head], rest: tail.raw === '' ? after : [tail, ...after] }
    }
    return undefined
  }
  return { line: tokens, rest: [] }
}

/**
 * Splits the inline tokens of a paragraph that starts with the marker into the
 * custom title (the rest of the marker line) and the body (the lines after it).
 * Returns `undefined` when the paragraph cannot be an alert: the marker is not
 * at the start of a text token, or markup crosses the end of the marker line.
 */
function splitMarkerLine(
  tokens: Token[]
): { titleTokens: Token[]; bodyTokens: Token[] } | undefined {
  const lines = cutFirstLine(tokens)
  if (!lines) {
    return undefined
  }
  const [first, ...others] = lines.line
  if (first?.type !== 'text' || !MARKER_PREFIX.test(first.raw)) {
    return undefined
  }
  const line = [
    {
      ...first,
      raw: first.raw.replace(MARKER_PREFIX, ''),
      text: first.text.replace(MARKER_PREFIX, ''),
    },
    ...others,
  ]
  const titleTokens = line
    .map((token, index) =>
      index === line.length - 1 && token.type === 'text'
        ? { ...token, raw: token.raw.trimEnd(), text: token.text.trimEnd() }
        : token
    )
    .filter(token => token.type !== 'text' || token.raw !== '')
  return { titleTokens, bodyTokens: lines.rest }
}

function parseAlert({
  raw,
  blocks,
}: {
  raw: string
  blocks: Token[]
}): GitHubAlertToken | undefined {
  const start = blocks.findIndex(block => block.type !== 'space')
  const paragraph = blocks[start]
  if (paragraph?.type !== 'paragraph' || !paragraph.tokens) {
    return undefined
  }
  const marker = MARKER_LINE.exec(paragraph.raw)
  const kind = ALERT_KINDS.find(alertKind => alertKind.toUpperCase() === marker?.groups?.['type'])
  const split = kind && splitMarkerLine(paragraph.tokens)
  if (!(kind && split)) {
    return undefined
  }
  const rest = afterFirstLine(paragraph.raw)
  const remainder: Token[] =
    split.bodyTokens.length > 0
      ? [{ ...paragraph, raw: rest, text: rest.replace(/\n$/u, ''), tokens: split.bodyTokens }]
      : []
  return {
    type: ALERT_TOKEN_TYPE,
    raw,
    kind,
    titleTokens: split.titleTokens,
    tokens: [...remainder, ...blocks.slice(start + 1)],
  }
}

/** Reads an alert token back from the loosely typed token that marked passes to renderers. */
function readAlertToken(token: Tokens.Generic): GitHubAlertToken | undefined {
  const kind = ALERT_KINDS.find(alertKind => alertKind === token['kind'])
  const titleTokens: unknown = token['titleTokens']
  if (kind === undefined || !Array.isArray(titleTokens) || token.tokens === undefined) {
    return undefined
  }
  return { type: ALERT_TOKEN_TYPE, raw: token.raw, kind, titleTokens, tokens: token.tokens }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderAlert({
  kind,
  titleHtml,
  config,
  contentHtml,
}: {
  kind: AlertKind
  titleHtml: string
  config: AlertConfig
  contentHtml: string
}): string {
  const { tags, classNames, iconElementHtml } = config
  const containerClass = `${classNames.container} ${classNames.container}-${kind}`
  return (
    `<${tags.container} class="${escapeHtml(containerClass)}">` +
    `<${tags.title} class="${escapeHtml(classNames.title)}">` +
    `<${tags.icon} class="${escapeHtml(classNames.icon)}">${iconElementHtml}</${tags.icon}>` +
    `${titleHtml}</${tags.title}>` +
    `<${tags.content} class="${escapeHtml(classNames.content)}">${contentHtml}</${tags.content}>` +
    `</${tags.container}>\n`
  )
}

/**
 * A marked extension that renders GitHub alerts (`> [!NOTE]`, `> [!TIP]`,
 * `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`) as HTML.
 */
export function markedGitHubAlerts(options: MarkedGitHubAlertsOptions = {}): MarkedExtension {
  const baseConfig = mergeConfig(DEFAULT_CONFIG, options.defaultConfig)

  return {
    walkTokens(token) {
      if (token.type === 'blockquote' && token.tokens) {
        const alert = parseAlert({ raw: token.raw, blocks: token.tokens })
        if (alert) {
          Object.assign(token, alert)
        }
      }
    },
    extensions: [
      {
        name: ALERT_TOKEN_TYPE,
        childTokens: ['titleTokens', 'tokens'],
        renderer(token) {
          const alert = readAlertToken(token)
          if (!alert) {
            return false
          }
          return renderAlert({
            kind: alert.kind,
            titleHtml:
              alert.titleTokens.length > 0
                ? this.parser.parseInline(alert.titleTokens)
                : DEFAULT_TITLES[alert.kind],
            config: mergeConfig(baseConfig, options.alerts?.[alert.kind]),
            contentHtml: this.parser.parse(alert.tokens),
          })
        },
      },
    ],
  }
}

export default markedGitHubAlerts
