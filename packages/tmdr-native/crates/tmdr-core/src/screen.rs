//! The terminal side of a preview: the session, the pacer, the presenter, and input routed to the page, the engine
//! or the runtime itself.

#![expect(unused_variables, reason = "not ported yet")]

use std::collections::BTreeMap;

use crate::app::App;
use crate::frames::ahead::Ahead;
use crate::frames::bands::Bands;
use crate::frames::present::{Presenter, Sprite};
use crate::sys::{Env, Errno, Fd, Plat, RequestId};
use crate::term::ImageId;
use crate::term::session::Terminal;

/// Two presses within this long and this close are one double click.
pub const CLICK_MS: f64 = 500.0;
pub const CLICK_PX: f64 = 4.0;
/// The one snapshot after the last dirt, for paints that follow no event (image decode, font swap).
pub const TRAILING_MS: f64 = 100.0;
/// An animated image on the screen is looked at once for every frame of it, and never more often than this: screen
/// recordings have 10 to 25 frames a second, and a look costs a snapshot and mostly an upload.
pub const FILM_MIN_MS: f64 = 50.0;
/// After a look the page and the terminal are left alone for this many times as long as it kept them busy, the
/// terminal's ack included. So a frame that a scroll or a key needs finds them free four times in five, also over ssh.
pub const FILM_REST: f64 = 4.0;
/// An animated image that shows the same for one round of its frames and this long has ended.
pub const FILM_ENDED_MS: f64 = 1000.0;
pub const PARENT_CHECK_MS: f64 = 1000.0;
/// A hold that no page.present ends lets frames through after this long, so the pane never freezes.
pub const HOLD_MAX_MS: f64 = 3000.0;
/// A new Rex pane has a stand-in size until a window takes it: the first frame waits this long for its own.
pub const SIZE_WAIT_MS: f64 = 600.0;
/// A sequence cut off for this long is what was typed (a lone ESC).
pub const INPUT_SETTLE_MS: f64 = 50.0;

/// Rows [y0, y1) in CSS pixels; none when y1 <= y0.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CssRows {
    pub y0: f64,
    pub y1: f64,
}

impl CssRows {
    pub fn none(self) -> bool {
        todo!("screen.blood CssRows.none")
    }

    /// The rows from the first of either to the last of either.
    pub fn join(self, other: CssRows) -> CssRows {
        todo!("screen.blood CssRows.join")
    }

    pub fn shared(self, other: CssRows) -> CssRows {
        todo!("screen.blood CssRows.shared")
    }
}

/// A box in CSS pixels (Blood's Rect64); nothing when `w` is 0.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CssBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The animated images on the screen: the document's rows from the first to the last of them (none: there is none),
/// the shortest time a frame shows and one round of all frames.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Film {
    pub rows: CssRows,
    pub every: f64,
    pub round: f64,
    /// When to look at them next, when the last look began while its cost is not known yet, and when they last
    /// changed or the page last said something.
    pub next: f64,
    pub looked: Option<f64>,
    pub changed: f64,
}

impl Film {
    /// Whether they can still show something new.
    pub fn plays(&self, now: f64) -> bool {
        todo!("screen.blood Film.plays")
    }

    /// The last look is over: when the next one is due.
    pub fn rest(&mut self, now: f64) {
        todo!("screen.blood Film.rest")
    }
}

#[derive(Debug)]
pub struct Screen {
    pub active: bool,
    pub term: Terminal,
    pub presenter: Presenter,
    /// Device pixels per CSS pixel.
    pub scale: f64,
    /// The snapshots' width in device pixels: the pane's, less the columns that make no whole CSS pixel.
    pub px_w: u32,
    pub pane_w: u32,
    pub pane_h: u32,
    pub dirty: bool,
    pub trailing: bool,
    pub last_dirt: f64,
    /// The page view is on its way to another document: the terminal keeps the last frame until the engine says the
    /// new one is ready to show (page.present), as Chromium holds the last frame until the next document paints.
    pub held: bool,
    pub held_since: f64,
    /// The page sent its first dirt: before that there is nothing worth a frame.
    pub painted: bool,
    /// The pane has the size Rex gives it before a window takes it, and since when a frame has waited for its own.
    pub stand_in: bool,
    pub size_wait_since: Option<f64>,
    /// The root scroller's offset as the page last said it (or as the wheel ticks sent will leave it), and where it
    /// was when the last snapshot was asked for.
    pub sx: f64,
    pub sy: f64,
    pub snap_sx: f64,
    pub snap_sy: f64,
    /// The page changed in a way that may have changed rows off screen too: cached images are stale.
    pub change: bool,
    /// The rows that changed when `dirty` is all that is set: of the document, and of the pane.
    pub part_doc: CssRows,
    pub part_pane: CssRows,
    /// What the page last said about its layout: the bottom of the pinned header and the largest offset, in CSS
    /// pixels, and whether a popover is open.
    pub pin_css: f64,
    pub max_sy: f64,
    pub popover: bool,
    /// The animated images on the screen.
    pub film: Film,
    /// What floats below the header over the rows that scroll, and its sprite.
    pub float_css: CssBox,
    pub sprite: Sprite,
    pub sprite_px: Vec<u8>,
    /// The bands' rows are at whole device-pixel offsets, so a scroll can move them.
    pub aligned: bool,
    /// The band presenter's model and the buffer its uploads are put together in.
    pub bands: Bands,
    pub up: Vec<u8>,
    /// The rows taken before a scroll shows them.
    pub ahead: Ahead,
    /// TMDR_FLAT=1: every frame one whole image. TMDR_VERIFY_BANDS=1: check the bands after every diff frame.
    pub flat: bool,
    pub verify: bool,
    /// TMDR_DEBUG with TMDR_DEBUG_FRAMES: every frame shown goes to a temp file, named on stderr.
    pub debug_frames: bool,
    pub pixels: BTreeMap<ImageId, Vec<u8>>,
    /// Wheel calls sent and not answered, and the offset each was predicted to leave.
    pub wheel_pending: u32,
    pub expected: Vec<Option<f64>>,
    /// The last answers agreed with the predictions: the next tick may be drawn before its answer.
    pub predict_ok: bool,
    /// The wheel call of this turn, until it goes to the page: its request and its script.
    pub wheel_call: Option<(RequestId, String)>,
    pub wheel_dx: i32,
    pub wheel_dy: i32,
    pub wheel_x: f64,
    pub wheel_y: f64,
    pub told_wheel: bool,
    pub cursor_busy: bool,
    pub cursor: String,
    pub press_at: f64,
    pub press_x: f64,
    pub press_y: f64,
    pub press_button: u8,
    pub clicks: u32,
    pub title_shown: String,
    pub parent: i32,
    pub parent_checked: f64,
    /// Printed after the terminal is reset, for an exit 1 the terminal caused.
    pub message: Option<&'static str>,
    /// Uploads the terminal answered with an error (q=1 leaves only errors).
    pub upload_errors: u64,
    /// TMDR_PERF_LOG: one line per frame and per wheel read.
    pub perf: Option<Fd>,
}

impl Screen {
    pub fn inactive() -> Screen {
        todo!("screen.blood Screen.inactive")
    }
}

/// PIXEL_DISPLAY_SCALE, else the backing scale of the display under the terminal, else 1.
pub fn display_scale(plat: &dyn Plat, env: &dyn Env) -> f64 {
    todo!("screen.blood display_scale")
}

impl App<'_> {
    /// Takes the terminal: raw mode, modes, probes, signals and the owner check. Fails when there is no terminal to
    /// take.
    pub fn start_screen(&mut self) -> Result<(), Errno> {
        todo!("screen.blood App.start_screen")
    }

    /// Appends `<ms> <line>` to the TMDR_PERF_LOG file, if there is one. The clock is mach_absolute_time in ms, the
    /// same clock as Python's time.monotonic, so scripts/perf can line it up with what the pty saw.
    pub fn perf(&self, line: impl FnOnce() -> String) {
        todo!("screen.blood App.perf")
    }

    /// Sizes the page view to the pane: CSS size = pane pixels / scale. Only a change resizes. A pane an odd number of
    /// pixels wide keeps its last column empty: a snapshot of 2737 pixels for 1368 CSS pixels would be resampled, and
    /// its rows would be no document rows that a scroll can move.
    pub fn apply_size(&mut self) {
        todo!("screen.blood App.apply_size")
    }

    /// The page painted (page.js's dirt). `kind` says what changed: "scroll" the root scroller only, which needs no
    /// frame once one shows that offset; "rows" the rows y0 to y1 of the view and nothing else; else anything.
    pub fn page_dirt(&mut self, json: &str) {
        todo!("screen.blood App.page_dirt")
    }

    /// The page view leaves its document (a link, history, a reload, the page cache): no frame until page.present.
    pub fn hold_frames(&mut self) {
        todo!("screen.blood App.hold_frames")
    }

    /// The engine laid the new document out, tabs and all: show it.
    pub fn present_page(&mut self) {
        todo!("screen.blood App.present_page")
    }

    /// pageNative.pointer's answer: the CSS cursor, mirrored with OSC 22. None when the call failed.
    pub fn cursor_answer(&mut self, json: Option<&str>) {
        todo!("screen.blood App.cursor_answer")
    }

    pub fn selection_answer(&mut self, json: &str) {
        todo!("screen.blood App.selection_answer")
    }

    pub fn set_title(&mut self, title: &str) {
        todo!("screen.blood App.set_title")
    }

    pub fn copy_text(&mut self, text: &str) {
        todo!("screen.blood App.copy_text")
    }

    /// The tty has bytes: decode and route them.
    pub fn terminal_readable(&mut self) {
        todo!("screen.blood App.terminal_readable")
    }

    pub fn terminal_resized(&mut self) {
        todo!("screen.blood App.terminal_resized")
    }

    /// Whether `sy` is where the page will be once it ran the wheel calls sent so far: none waits for its answer, or
    /// the last one was predicted. If not, a snapshot shows the page at an offset only the answer will tell.
    pub fn offset_known(&self) -> bool {
        todo!("screen.blood App.offset_known")
    }

    /// Sends the wheel call of this turn, if it has not gone yet.
    pub fn flush_wheel(&mut self) {
        todo!("screen.blood App.flush_wheel")
    }

    /// pageNative.wheel answered. A prediction it confirms needs nothing; one it does not, or a tick that moved a
    /// scroller other than the root, makes the next frame show what the page says.
    pub fn wheel_answer(&mut self, ok: bool, json: &str) {
        todo!("screen.blood App.wheel_answer")
    }

    /// The screen's timers: a cut-off sequence, the probe timeout, the owner check and the frame.
    pub fn screen_tick(&mut self, now: f64) {
        todo!("screen.blood App.screen_tick")
    }

    /// A frame is due and the pane may still get its own size.
    pub fn waits_for_size(&self, now: f64) -> bool {
        todo!("screen.blood App.waits_for_size")
    }

    /// Milliseconds until the screen needs a turn.
    pub fn screen_deadline(&self, now: f64) -> f64 {
        todo!("screen.blood App.screen_deadline")
    }

    /// Gives the terminal back: the reset bytes and the tty's settings, then the message, if any.
    pub fn leave_screen(&mut self) {
        todo!("screen.blood App.leave_screen")
    }
}
