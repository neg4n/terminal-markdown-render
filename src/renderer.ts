import { parseArgs } from "node:util";

export const RENDERERS = ["pixel", "native"] as const;
export type Renderer = (typeof RENDERERS)[number];

export const RENDERER_CHOICE_ENV = "TMDR_RENDERER";

/** `args` is the command line without --renderer, which neither renderer's own command line knows. */
export type RendererChoice = { kind: Renderer; args: string[] } | { kind: "invalid"; reason: string };

export function chooseRenderer(args: readonly string[], env: NodeJS.ProcessEnv): RendererChoice {
  // Not strict: the chosen renderer reports every other mistake. --split and --size are named so that their values are
  // read as values.
  const { tokens } = parseArgs({
    args: [...args],
    strict: false,
    allowPositionals: true,
    tokens: true,
    options: { renderer: { type: "string" }, split: { type: "string" }, size: { type: "string" } },
  });
  const rest = [...args];
  let name = env[RENDERER_CHOICE_ENV] || "pixel";
  let source = RENDERER_CHOICE_ENV;
  for (const token of tokens.toReversed()) {
    if (token.kind !== "option" || token.name !== "renderer") continue;
    // The last --renderer wins, as with the other options.
    if (source !== "--renderer") name = token.value ?? "";
    source = "--renderer";
    rest.splice(token.index, token.value === undefined || token.inlineValue ? 1 : 2);
  }
  const kind = RENDERERS.find((renderer) => renderer === name);
  if (!kind) return { kind: "invalid", reason: `invalid ${source}${name && ` ${name}`} (${RENDERERS.join(", ")})` };
  return { kind, args: rest };
}
