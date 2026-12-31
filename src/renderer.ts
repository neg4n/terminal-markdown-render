import os from "node:os";
import { parseArgs } from "node:util";

import { findNative, installedBinary, startProblem } from "./native-binary";
import type { NativeHost } from "./native-binary";
import { pixelProblem } from "./runtime";

export const RENDERERS = ["pixel", "native"] as const;
export type Renderer = (typeof RENDERERS)[number];

export const RENDERER_CHOICE_ENV = "TMDR_RENDERER";

/** `args` is the command line without --renderer, which neither renderer's own command line knows. */
export type RendererChoice = { kind: Renderer | "auto"; args: string[] } | { kind: "invalid"; args: string[]; reason: string };

/** What the command line and the environment ask for. "auto" is no wish. */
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
  let name = env[RENDERER_CHOICE_ENV] || null;
  let source = RENDERER_CHOICE_ENV;
  for (const token of tokens.toReversed()) {
    if (token.kind !== "option" || token.name !== "renderer") continue;
    // The last --renderer wins, as with the other options.
    if (source !== "--renderer") name = token.value ?? "";
    source = "--renderer";
    rest.splice(token.index, token.value === undefined || token.inlineValue ? 1 : 2);
  }
  if (name === null) return { kind: "auto", args: rest };
  const kind = RENDERERS.find((renderer) => renderer === name);
  if (!kind) return { kind: "invalid", args: rest, reason: `invalid ${source}${name && ` ${name}`} (${RENDERERS.join(", ")})` };
  return { kind, args: rest };
}

export interface Host extends NativeHost {
  /** Why pixel cannot draw here, or null. */
  pixelProblem(): string | null;
}

export type PickedRenderer = { kind: "native"; binary: string } | { kind: "pixel" } | { kind: "none"; reason: string };

/** Native wherever it can run, else pixel. A renderer that was asked for is never replaced by the other one. */
export function pickRenderer(asked: Renderer | "auto", host: Host): PickedRenderer {
  if (asked !== "pixel") {
    const native = findNative(host);
    if (native.kind === "ready") return { kind: "native", binary: native.binary };
    if (asked === "native") return { kind: "none", reason: native.reason };
  }
  const reason = host.pixelProblem();
  return reason === null ? { kind: "pixel" } : { kind: "none", reason };
}

/** What draws on this machine, for a preview in a terminal and for one in a Rex block. */
export function pickHere(choice: RendererChoice): PickedRenderer {
  if (choice.kind === "invalid") return { kind: "none", reason: choice.reason };
  const { platform, arch } = process;
  return pickRenderer(choice.kind, {
    platform,
    arch,
    release: os.release(),
    installedBinary,
    startProblem,
    pixelProblem: () => pixelProblem(platform, arch),
  });
}
