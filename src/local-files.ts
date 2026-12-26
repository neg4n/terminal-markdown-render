import { pathToFileURL } from "node:url";

import { decodePath, hasMarkdownExtension, resolveLocal } from "./paths";
import type { PaneAuthority } from "./authority";

export const SCHEME = "md";

export class LocalFiles {
  readonly mainFile: string;
  readonly #shownFile: () => string | null;
  readonly #authority: PaneAuthority;

  constructor(mainFile: string, shownFile: () => string | null, authority: PaneAuthority) {
    this.mainFile = mainFile;
    this.#shownFile = shownFile;
    this.#authority = authority;
  }

  urlOf(absolute: string): string {
    return `${SCHEME}://${this.#authority}${pathToFileURL(absolute).pathname}`;
  }

  owns(url: string): boolean {
    if (!URL.canParse(url)) return false;
    const parsed = new URL(url);
    return parsed.protocol === `${SCHEME}:` && parsed.host === this.#authority;
  }

  fileAt(pathname: string): string | null {
    const decoded = decodePath(pathname);
    return decoded === null ? null : resolveLocal(decoded, this.#shownFile() ?? this.mainFile);
  }

  markdownAt(url: string): string | null {
    if (!this.owns(url)) return null;
    const target = this.fileAt(new URL(url).pathname);
    return target !== null && this.isMarkdown(target) ? target : null;
  }

  isMarkdown(target: string): boolean {
    return target === this.mainFile || hasMarkdownExtension(target);
  }
}
