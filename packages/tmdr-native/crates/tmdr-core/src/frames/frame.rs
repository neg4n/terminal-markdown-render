//! The frames: when to take a snapshot, of what, and which pixels go to the terminal (DESIGN.md 6.2).
//!
//! - A scroll of the root scroller with nothing else changed is a scroll frame: the bands move (bands.rs), and a
//!   strip snapshot covers only the rows no image the terminal holds has. A wheel tick makes one at once from its
//!   predicted offset, before the page's answer, which then confirms it or corrects it.
//! - Anything else is a diff frame: a snapshot, row hashes compared with what the terminal shows, and only the rows
//!   that changed go up, as one image. The snapshot is of the whole pane, or of the rows the page says changed when it
//!   knows them (a "part" frame: hover, a popover, a scroller inside the page). The trailing snapshot 100 ms after the last change is one too, and
//!   corrects whatever a scroll frame trusted that was not so.
//! - An animated image changes with no word from the page. While one plays on the screen and nothing else happens, its
//!   rows are a part frame at its own pace (film_waits).
//! - Inside tmux (Unicode placeholders) and with TMDR_FLAT=1 every frame is one whole image (flat_frame).
//!
//! TMDR_VERIFY_BANDS=1 keeps a copy of every image, composes the bands after each diff frame and compares them with
//! the snapshot, and logs `verify` lines to TMDR_PERF_LOG (or stderr).

#![expect(unused_variables, reason = "not ported yet")]

use super::bands::Cmd;
use crate::app::App;
use crate::term::ImageId;

/// Images no band shows stay in the terminal up to this many panes of bytes, for scrolling back.
/// It holds the pane, the rows taken ahead (Bands::window: two and a half panes) and the strips that run past them.
pub const CACHE_PANES: u64 = 4;

impl App<'_> {
    /// Device pixels per CSS pixel of the page view's snapshots when that is a whole number, else 0: strips and
    /// document rows need whole pixels.
    pub fn whole_scale(&self) -> u32 {
        todo!("frames.blood App.whole_scale")
    }

    /// The pinned rows (the sticky header) in device pixels.
    pub fn pin_rows(&self, k: u32) -> u32 {
        todo!("frames.blood App.pin_rows")
    }

    /// Forgets what the terminal shows: the next frame frees every image and is whole.
    pub fn reset_bands(&mut self) {
        todo!("frames.blood App.reset_bands")
    }

    /// The bytes that the images of an animated image may still grow by. Rows taken ahead leave them free, or every
    /// frame of it would push out a strip and every strip would be taken again.
    pub fn film_reserve(&self) -> u64 {
        todo!("frames.blood App.film_reserve")
    }

    pub fn cache_budget(&self) -> u64 {
        todo!("frames.blood App.cache_budget")
    }

    /// The pacer: a frame when the page changed or scrolled and the terminal took the last frame, and once more 100 ms
    /// after the last change.
    pub fn frame(&mut self, now: f64) {
        todo!("frames.blood App.frame")
    }

    /// Whether an animated image plays on the screen and nothing else is going on: the page was left alone for as long
    /// as a settle takes, and the terminal takes what it is sent.
    pub fn film_waits(&self, now: f64) -> bool {
        todo!("frames.blood App.film_waits")
    }

    /// Writes a frame's bytes; a terminal that is gone ends the run, and so does the signal that ended the wait for it.
    pub fn write_frame(&mut self, out: &str) {
        todo!("frames.blood App.write_frame")
    }

    /// TMDR_VERIFY_BANDS and TMDR_DEBUG_FRAMES: a copy of each image's pixels.
    pub fn keep_pixels(&mut self, id: ImageId, pixels: &[u8]) {
        todo!("frames.blood App.keep_pixels")
    }

    pub fn forget_pixels(&mut self, cmds: &[Cmd]) {
        todo!("frames.blood App.forget_pixels")
    }
}
