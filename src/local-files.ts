import { pathToFileURL } from "node:url";

import { decodePath, hasMarkdownExtension, resolveLocal } from "./paths";

export const SCHEME = "md";

export class LocalFiles {
  readonly mainFile: string;
  readonly #shownFile: () => string | null;

  constructor(mainFile: string, shownFile: () => string | null) {
    this.mainFile = mainFile;
    this.#shownFile = shownFile;
  }

  urlOf(absolute: string): string {
    return `${SCHEME}://local${pathToFileURL(absolute).pathname}`;
  }

  fileAt(pathname: string): string | null {
    const decoded = decodePath(pathname);
    return decoded === null ? null : resolveLocal(decoded, this.#shownFile() ?? this.mainFile);
  }

  markdownAt(url: string): string | null {
    if (!URL.canParse(url)) return null;
    const parsed = new URL(url);
    if (parsed.protocol !== `${SCHEME}:`) return null;
    const target = this.fileAt(parsed.pathname);
    return target !== null && this.isMarkdown(target) ? target : null;
  }

  isMarkdown(target: string): boolean {
    return target === this.mainFile || hasMarkdownExtension(target);
  }
}
