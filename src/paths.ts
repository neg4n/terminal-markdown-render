const MARKDOWN_EXTENSION = /\.(md|markdown|mdown|mkdn|mkd|mdx)$/i;

export function hasMarkdownExtension(target: string): boolean {
  return MARKDOWN_EXTENSION.test(target);
}

// Decodes the path of an md: URL. A malformed percent escape, as in 100%.md, names no file, so it gives null.
export function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}
