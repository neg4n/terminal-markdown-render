//! What the program does for its command line: `tmdr <file>` and the flags of src/cli.ts, and the checks that have
//! flags of their own.

#![expect(unused_variables, reason = "not ported yet")]

use crate::sys::Sys;

/// Runs the program with the arguments after its own name, and answers its exit code.
pub fn main(sys: Sys<'_>, args: &[String]) -> u8 {
    todo!("main.blood main")
}

/// `tmdr <file>` and the flags of src/cli.ts.
pub fn cli(sys: Sys<'_>, args: &[String]) -> u8 {
    todo!("main.blood cli")
}

/// The preview in this pane.
pub fn preview(sys: Sys<'_>, file: &str) -> u8 {
    todo!("main.blood preview")
}

/// `tmdr --dump-html <file>`: the engine alone renders the file and writes the page's HTML to stdout.
pub fn dump_html(sys: Sys<'_>, file: &str) -> u8 {
    todo!("main.blood dump_html")
}

/// `tmdr --bridge-selftest [file]`: compares protocol.ts with the runtime, then runs the engine-side checks.
pub fn bridge_selftest(sys: Sys<'_>, file: &str) -> u8 {
    todo!("main.blood bridge_selftest")
}
