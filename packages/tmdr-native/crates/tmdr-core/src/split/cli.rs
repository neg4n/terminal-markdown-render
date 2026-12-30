//! Splits in the terminals that have a command line for it: kitty (`kitten @`), cmux, herdr, tty7, supacode and
//! thurm. Each follows its module in pixel's dist/terminal/terminals: the same commands with the same arguments, in
//! the same order, and the same messages. Where pixel reads a field of an answer that is not there, JavaScript throws
//! a TypeError; here a missing field reads as empty.

#![expect(dead_code, unused_variables, reason = "not ported yet")]

use super::{CannotSplit, PaneAsk};
use crate::sys::Sys;

pub const KITTY_SETUP_HINT: &str = "kitty has remote control switched off, which is required for this feature
Add these two lines to kitty.conf (usually ~/.config/kitty/kitty.conf), then fully quit and reopen kitty:
  allow_remote_control socket-only
  listen_on unix:/tmp/kitty";

pub const SUPACODE_BUNDLED_CLI: &str = "/Applications/supacode.app/Contents/Resources/bin/supacode";

pub const THURM_LAYOUT_SAVE_MS: u32 = 600;

pub(super) fn split_kitty(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_cli.blood split_kitty")
}

pub(super) fn split_cmux(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_cli.blood split_cmux")
}

pub(super) fn split_herdr(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_cli.blood split_herdr")
}

pub(super) fn split_tty7(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_cli.blood split_tty7")
}

pub(super) fn split_supacode(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_cli.blood split_supacode")
}

pub(super) fn split_thurm(sys: Sys<'_>, ask: &PaneAsk) -> Result<(), CannotSplit> {
    todo!("split_cli.blood split_thurm")
}
