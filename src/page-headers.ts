import { SCHEME } from "./local-files";

const CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "font-src data:",
  `img-src ${SCHEME}: https: http: data:`,
  `media-src ${SCHEME}: https: http: data:`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

// The headers of every page the pane serves. no-store keeps Chromium from answering a traversal from a cache, so every
// visit is served, and its generation minted, by the app.
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": CSP,
  "cache-control": "no-store",
};
