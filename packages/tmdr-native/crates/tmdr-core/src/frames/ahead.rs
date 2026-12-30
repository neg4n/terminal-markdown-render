//! Rows taken before a scroll shows them, so that a wheel tick only moves what the terminal already holds.
//!
//! The page view is the size of the pane, and a snapshot shows nothing past it. So the page goes to the rows, for the
//! length of one snapshot: `Web::peek` queues three things in WebKit back to back, a script that scrolls the root to the
//! rows, a snapshot of a strip, and a script that scrolls back. Nothing this process sends gets in between, and
//! page-native.ts reports the real offset if anything in the page asks meanwhile. The pixels are turned into RGBA,
//! hashed and put in shared memory off the main thread. The strip then goes to the terminal as an image with no
//! placement and into the model (bands.rs) as one more cached image.
//!
//! One strip is on its way at a time, from the page to the terminal's ack, and only while the page is still: nothing
//! that changed it, moved it by itself or may still move it for QUIET_MS, no button held, no popover open. A wheel is
//! not in that list: its calls are answered at once, and strips are taken between the ticks.
//!
//! Every strip belongs to a generation. What makes cached rows stale (a change, another document, another size) starts
//! the next one, and a strip asked for in an older one is dropped.
//!
//! Terminals that take pixels inline (Medium::Direct) get none: 4 MB of zlib in the tty for rows nobody may look at
//! would hold up the frames behind it. TMDR_AHEAD=0 turns strips off, TMDR_AHEAD=1 on for every medium.

#![expect(unused_variables, reason = "not ported yet")]

use super::present::Upload;
use crate::app::App;
use crate::sys::{Env, Plat, RequestId};
use crate::term::ImageId;

/// Device rows of one strip.
pub const STRIP_ROWS: u32 = 384;
/// CSS pixels of margin above and below a strip, snapshot and thrown away: WebKit leaves out a box that lies outside
/// the rectangle even when the ink of its letters reaches into it.
pub const MARGIN_CSS: u32 = 16;
/// How long the page must be left alone before a strip is taken.
pub const QUIET_MS: f64 = 150.0;
/// Strips that failed in a row before no more are asked for.
pub const MAX_FAILURES: u32 = 3;

#[derive(Debug, Default)]
pub struct Ahead {
    pub off: bool,
    pub inline_too: bool,
    /// What makes cached rows stale starts the next generation (Blood: gen).
    pub generation: u64,
    /// The strip asked for: document rows [doc, doc + rows) in device pixels, with the page at `y`.
    pub request: Option<RequestId>,
    pub asked_generation: u64,
    pub doc: i64,
    pub rows: u32,
    pub y: i64,
    pub asked: f64,
    pub shm: String,
    /// The query whose reply is the ack of the strip sent to the terminal, until it comes, and the strip's image.
    pub ack: Option<ImageId>,
    pub ack_since: f64,
    pub image: Option<ImageId>,
    pub sent: Upload,
    pub taken: Upload,
    /// When something last changed the page or may have moved it, and whether a mouse button is down.
    pub disturbed: f64,
    pub pressed: bool,
    pub failures: u32,
    /// When to look again, if nothing else wakes the loop.
    pub wake: Option<f64>,
}

impl Ahead {
    /// Reads TMDR_AHEAD.
    pub fn configure(&mut self, env: &dyn Env) {
        todo!("ahead.blood Ahead.configure")
    }

    /// Something changed the page or may be moving it. `stale`: the cached rows are no longer the page's.
    pub fn disturb(&mut self, now: f64, stale: bool) {
        todo!("ahead.blood Ahead.disturb")
    }

    /// Removes the objects of strips the terminal may not have read, on the way out.
    pub fn release(&mut self, plat: &dyn Plat) {
        todo!("ahead.blood Ahead.release")
    }
}

impl App<'_> {
    /// Asks for the next strip, if there is one to take and the page and the terminal are still.
    pub fn take_ahead(&mut self, now: f64) {
        todo!("ahead.blood App.take_ahead")
    }

    /// The strip came: into the model and to the terminal, unless something it was taken from is gone.
    pub fn peeked(&mut self, request: RequestId, ok: bool, shm: bool, json: &str) {
        todo!("ahead.blood App.peeked")
    }

    /// A graphics reply about a strip: true when it was one. The terminal refusing an image ends strips for this run.
    pub fn ahead_reply(&mut self, id: ImageId, ok: bool) -> bool {
        todo!("ahead.blood App.ahead_reply")
    }
}
