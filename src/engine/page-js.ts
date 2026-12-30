// The page view's user script, packages/tmdr-native/gen/page.js: pageApi, installed as pane.ts installs it in Electron, then
// pageNative. WebKit runs it in an isolated world at document end, before the runtime can send any call.
import { CURRENT_SECTION_CLASS, OUTLINE_ID } from "../page-ids";
import { INSTALL } from "../page-script";
import { filmOf } from "./film";
import { pageNative } from "./page-native";
import type { PageNativeIds } from "./page-native";

const IDS: PageNativeIds = { outline: OUTLINE_ID, currentClass: CURRENT_SECTION_CLASS, handler: "tmdr", header: "header.page-header" };

export const PAGE_SCRIPT = `${INSTALL};
void (globalThis.pageNative ??= (${String(pageNative)})(${JSON.stringify(IDS)}, ${String(filmOf)}));
`;
