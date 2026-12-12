import { lazy } from "./lazy";

type Settle = (html: string) => string;

const htmlTree = lazy<Settle>(async () => {
  const { defaultTreeAdapter, html, parseFragment, serialize } = await import("parse5");
  const context = defaultTreeAdapter.createElement("div", html.NS.HTML, []);
  return (source) => serialize(parseFragment(context, source, {}));
});

export async function settle(html: string): Promise<string> {
  return (await htmlTree.load())(html);
}
