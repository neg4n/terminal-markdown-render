//! `tmdr --bridge-selftest`: the runtime's half of the protocol, checked end to end. It compares the names in
//! protocol.ts (carried in the binary) with the ops and events the runtime knows, then loads a script in the engine
//! view that calls every op and checks the answers' shapes.

#![expect(unused_variables, reason = "not ported yet")]

use crate::sys::{Fd, Plat};

/// The quoted names in `export const <list> = [ ... ]` of protocol.ts.
pub fn protocol_list<'a>(source: &'a str, list: &str) -> Vec<&'a str> {
    todo!("selftest.blood protocol_list")
}

/// Differences between protocol.ts and the runtime, one line each; empty when they agree.
pub fn protocol_mismatches(source: &str) -> Vec<String> {
    todo!("selftest.blood protocol_mismatches")
}

/// The self-test's editor: connects to the sync socket and says where it is, as Neovim's plugin does.
pub fn selftest_editor(plat: &dyn Plat, path: &str) -> Option<Fd> {
    todo!("selftest.blood selftest_editor")
}

/// The page script of the self-test's page view: what page.js posts, and nothing else.
pub const SELFTEST_PAGE_JS: &str = include_str!("selftest-page.js");

/// The engine view's document in the self-test.
pub const SELFTEST_HTML: &str = include_str!("selftest.html");
