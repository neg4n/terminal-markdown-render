import { pathToFileURL } from "node:url";

import { decodePath, hasMarkdownExtension, resolveLocal } from "./paths";

export const SCHEME = "md";

export class LocalFiles {
  readonly mainFile: string;

  constructor(mainFile: string) {
    this.mainFile = mainFile;
  }

  urlOf(absolute: string): string {
    return `${SCHEME}://local${pathToFileURL(absolute).pathname}`;
  }

  fileAt(pathname: string, shown: string | null): string | null {
    const decoded = decodePath(pathname);
    return decoded === null ? null : resolveLocal(decoded, shown ?? this.mainFile);
  }

  markdownAt(url: string, shown: string | null): string | null {
    if (!URL.canParse(url)) return null;
    const parsed = new URL(url);
    if (parsed.protocol !== `${SCHEME}:`) return null;
    const target = this.fileAt(parsed.pathname, shown);
    return target !== null && this.isMarkdown(target) ? target : null;
  }

  isMarkdown(target: string): boolean {
    return target === this.mainFile || hasMarkdownExtension(target);
  }
}
