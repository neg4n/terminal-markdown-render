import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { checkLibraries, nativePackage } from "../native-binary";
import { chooseRenderer, RENDERER_CHOICE_ENV } from "../renderer";

export type BlockRenderer =
  | { readonly kind: "native"; readonly binary: string }
  | { readonly kind: "pixel" }
  | { readonly kind: "none"; readonly reason: string };

// Which renderer draws the blocks here: what TMDR_RENDERER names, else native where it runs, else pixel.
export function blockRenderer(env: NodeJS.ProcessEnv): BlockRenderer {
  const wanted = env[RENDERER_CHOICE_ENV] ? chooseRenderer([], env) : null;
  if (wanted?.kind === "invalid") return { kind: "none", reason: wanted.reason };
  if (wanted?.kind === "pixel") return { kind: "pixel" };
  const native = nativeHere();
  return native.kind === "none" && wanted === null ? { kind: "pixel" } : native;
}

function nativeHere(): BlockRenderer {
  const found = nativePackage({ platform: process.platform, arch: process.arch, release: os.release() });
  if (found.kind === "unsupported") return { kind: "none", reason: found.reason };
  try {
    const binary = path.join(path.dirname(require.resolve(`${found.name}/package.json`)), "tmdr");
    // A checkout of the repository has the package without the binary.
    fs.accessSync(binary, fs.constants.X_OK);
    if (process.platform === "linux") checkLibraries(binary);
    return { kind: "native", binary };
  } catch (error) {
    return { kind: "none", reason: error instanceof Error ? error.message : String(error) };
  }
}
