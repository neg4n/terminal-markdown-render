//! `tmdr --bridge-selftest`: the runtime's half of the protocol, checked end to end. It compares the names in
//! protocol.ts (carried in the binary) with the ops and events the runtime knows, then loads a script in the engine
//! view that calls every op and checks the answers' shapes.

use super::bridge::{ALL_OPS, op_of};
use super::tells::TELL_NAMES;
use crate::sys::{Fd, Plat};

/// The quoted names in `export const <list> = [ ... ]` of protocol.ts.
pub fn protocol_list<'a>(source: &'a str, list: &str) -> Vec<&'a str> {
    let names = || {
        let (_, rest) = source.split_once(&format!("export const {list} = ["))?;
        let (body, _) = rest.split_once(']')?;
        // What is between quotes: every second piece, unless its closing quote is missing.
        let pieces: Vec<&str> = body.split('"').collect();
        Some(pieces[..pieces.len() - 1].iter().skip(1).step_by(2).copied().collect())
    };
    names().unwrap_or_default()
}

/// Differences between protocol.ts and the runtime, one line each; empty when they agree.
pub fn protocol_mismatches(source: &str) -> Vec<String> {
    let [calls, syncs, events] = ["CALLS", "SYNC_CALLS", "EVENTS"].map(|list| protocol_list(source, list));
    let mut out = Vec::new();
    if calls.is_empty() || syncs.is_empty() || events.is_empty() {
        out.push("protocol.ts: a name list is missing or empty".to_owned());
    }
    for name in &calls {
        match op_of(name) {
            Some(op) if op.blocking() => {
                out.push(format!("{name} is in CALLS but the runtime answers it as a blocking call"));
            }
            Some(_) => {}
            None => out.push(format!("{name} is in CALLS but the runtime does not answer it")),
        }
    }
    for name in &syncs {
        match op_of(name) {
            Some(op) if op.blocking() => {}
            Some(_) => out.push(format!("{name} is in SYNC_CALLS but the runtime answers it as an async call")),
            None => out.push(format!("{name} is in SYNC_CALLS but the runtime does not answer it")),
        }
    }
    for name in ALL_OPS.map(|op| op.name()) {
        if !calls.contains(&name) && !syncs.contains(&name) {
            out.push(format!("the runtime answers {name}, which protocol.ts does not list"));
        }
    }
    for name in &events {
        if !TELL_NAMES.contains(name) {
            out.push(format!("{name} is in EVENTS but the runtime never sends it"));
        }
    }
    for name in TELL_NAMES {
        if !events.contains(&name) {
            out.push(format!("the runtime sends {name}, which protocol.ts does not list"));
        }
    }
    out
}

/// The self-test's editor: connects to the sync socket and says where it is, as Neovim's plugin does.
pub fn selftest_editor(plat: &dyn Plat, path: &str) -> Option<Fd> {
    let fd = plat.unix_connect(path).ok()?;
    let _ = plat.write(fd, b"{\"file\":\"/x.md\",\"line\":3}\n");
    Some(fd)
}

/// The page script of the self-test's page view: what page.js posts, and nothing else.
pub const SELFTEST_PAGE_JS: &str = include_str!("selftest-page.js");

/// The engine view's document in the self-test.
pub const SELFTEST_HTML: &str = include_str!("selftest.html");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_tss_lists_are_read() {
        let src = r#"
export const CALLS = [
  "ready", "log",
] as const satisfies readonly (keyof Calls)[];
export const SYNC_CALLS = ["fs.exists"] as const;
"#;
        assert_eq!(protocol_list(src, "CALLS"), ["ready", "log"]);
        assert_eq!(protocol_list(src, "SYNC_CALLS"), ["fs.exists"]);
        assert_eq!(protocol_list(src, "EVENTS"), [""; 0]);
    }

    #[test]
    fn the_runtime_and_protocol_ts_agree() {
        let source = include_str!("../../../../../../src/engine/protocol.ts");
        assert_eq!(protocol_mismatches(source), [""; 0]);
        assert_eq!(
            protocol_mismatches(&source.replace("\"quit\"", "\"quits\"")),
            [
                "quits is in CALLS but the runtime does not answer it",
                "the runtime answers quit, which protocol.ts does not list",
            ]
        );
    }
}
