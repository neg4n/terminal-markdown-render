//! Splits in the terminals that are driven through osascript: iTerm2 (AppleScript) and Ghostty 1.3 and newer
//! (JavaScript for Automation). The scripts are pixel's own, copied out of its modules at build time
//! (scripts/build-native.mjs), so the text osascript reads is the same; this file does what pixel's iterm2.js and
//! ghostty.js do around them.

#![expect(dead_code, unused_variables, reason = "not ported yet")]

use std::cmp::Ordering;

use super::{CannotSplit, EnvView, PaneAsk};
use crate::sys::Sys;

/// String.prototype.localeCompare(other, undefined, { numeric: true }) for version strings: runs of digits compare
/// as numbers, other characters with punctuation before digits before letters, letters without case.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    todo!("split_script.blood compare_versions")
}

/// pixel's ghostty module can script Ghostty only from 1.3.0, which it reads from TERM_PROGRAM_VERSION.
pub fn ghostty_scriptable(env: &EnvView) -> bool {
    todo!("split_script.blood ghostty_scriptable")
}

pub(super) fn split_iterm2(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_script.blood split_iterm2")
}

pub(super) fn split_ghostty(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_script.blood split_ghostty")
}
