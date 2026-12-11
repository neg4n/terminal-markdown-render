import { lazy } from "./lazy";

type Settle = (html: string) => string;

// parse5 is an ES module and this build is CommonJS, so it loads through import(), which tsc keeps as it is.
const htmlTree = lazy<Settle>(async () => {
  const { defaultTreeAdapter, html, parseFragment, serialize } = await import("parse5");
  const context = defaultTreeAdapter.createElement("div", html.NS.HTML, []);
  return (source) => serialize(parseFragment(context, source, {}));
});

// The tree a browser builds from `html` inside a <div>, written out again: the same page, with every element it
// opens closed before its end.
export async function settle(html: string): Promise<string> {
  return (await htmlTree.load())(html);
}
