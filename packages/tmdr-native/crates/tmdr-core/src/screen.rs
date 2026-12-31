//! The terminal side of a preview: the session, the pacer, the presenter, and input routed to the page, the engine
//! or the runtime itself.

use std::collections::BTreeMap;

use crate::app::{App, Awaiting, Mode, TTY_TOKEN};
use crate::engine::json::{json_field_bool, json_field_f64, json_field_str, json_string};
use crate::engine::tells::{Colors, Tell};
use crate::frames::ahead::Ahead;
use crate::frames::bands::Bands;
use crate::frames::present::{Presenter, Sprite, TMUX_ACK, cell_image_id};
use crate::split::{TmuxViewers, tmux_viewers};
use crate::sys::plat::{SIGHUP, SIGINT, SIGTERM, SIGWINCH};
use crate::sys::{
    Env, Errno, Eval, Fd, KeyInput, Plat, PointerInput, PointerKind, RequestId, ViewSize, Winsize, World,
};
use crate::term::input::{Input, MouseKind, Quiet};
use crate::term::keys::{KeyKind, MOD_ALT, MOD_CTRL, MOD_SHIFT, MOD_SUPER, Verdict};
use crate::term::session::{
    FILE_PROBE_ID, LAST_PROBE_ID, NO_GRAPHICS_MESSAGE, PROBE_ID, PROBE_TIMEOUT_MS, Probe, SHM_PROBE_ID, Terminal,
    color_queries,
};
use crate::term::{ImageId, Medium};
use crate::text::float;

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
/// CSI 16 t: how many pixels a text cell has.
const ASK_CELL_SIZE: &str = "\x1b[16t";
pub const PARENT_CHECK_MS: f64 = 1000.0;
/// A hold that no page.present ends lets frames through after this long, so the pane never freezes.
pub const HOLD_MAX_MS: f64 = 3000.0;
/// A new Rex pane has a stand-in size until a window takes it: the first frame waits this long for its own.
pub const SIZE_WAIT_MS: f64 = 600.0;
/// ESC, alone or with one more byte, was typed when nothing more came for this long.
pub const INPUT_SETTLE_MS: f64 = 50.0;
/// The end of anything longer, such as a paste, does not come any more after this long.
pub const INPUT_GIVE_UP_MS: f64 = 1000.0;
/// On the way out, the terminal has this long to answer what it was sent.
const LAST_REPLIES_MS: f64 = 1000.0;

/// Rows [y0, y1) in CSS pixels; none when y1 <= y0.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CssRows {
    pub y0: f64,
    pub y1: f64,
}

impl CssRows {
    pub fn none(self) -> bool {
        self.y1 <= self.y0
    }

    /// The rows from the first of either to the last of either.
    pub fn join(self, other: CssRows) -> CssRows {
        if self.none() {
            return other;
        }
        if other.none() {
            return self;
        }
        CssRows { y0: self.y0.min(other.y0), y1: self.y1.max(other.y1) }
    }

    pub fn shared(self, other: CssRows) -> CssRows {
        CssRows { y0: self.y0.max(other.y0), y1: self.y1.min(other.y1) }
    }
}

/// A box in CSS pixels; nothing when `w` is 0.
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
        !self.rows.none() && now - self.changed <= self.round + FILM_ENDED_MS
    }

    /// The last look is over: when the next one is due.
    pub fn rest(&mut self, now: f64) {
        let Some(looked) = self.looked.take() else { return };
        self.next = (looked + self.every.max(FILM_MIN_MS)).max(now + FILM_REST * (now - looked));
        // Whether it goes on shows only from the next look on, however long this one took.
        if self.changed >= looked {
            self.changed = self.next;
        }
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
    /// Who looked at this pane of tmux at the last look.
    pub tmux_viewers: Option<TmuxViewers>,
    /// The height of the terminal's text cells when the page's scale was chosen, and that scale.
    pub text: Option<(u32, f64)>,
    /// Uploads the terminal answered with an error (q=1 leaves only errors).
    pub upload_errors: u64,
    /// TMDR_PERF_LOG: one line per frame and per wheel read.
    pub perf: Option<Fd>,
}

impl Screen {
    pub fn inactive() -> Screen {
        Screen {
            active: false,
            term: Terminal::closed(),
            presenter: Presenter::default(),
            scale: 1.0,
            px_w: 0,
            pane_w: 0,
            pane_h: 0,
            dirty: false,
            trailing: false,
            last_dirt: 0.0,
            held: false,
            held_since: 0.0,
            painted: false,
            stand_in: false,
            size_wait_since: None,
            sx: 0.0,
            sy: 0.0,
            snap_sx: -1.0,
            snap_sy: -1.0,
            change: false,
            part_doc: CssRows::default(),
            part_pane: CssRows::default(),
            pin_css: 0.0,
            max_sy: 0.0,
            popover: false,
            film: Film::default(),
            float_css: CssBox::default(),
            sprite: Sprite::default(),
            sprite_px: Vec::new(),
            aligned: false,
            bands: Bands::default(),
            up: Vec::new(),
            ahead: Ahead::default(),
            flat: false,
            verify: false,
            debug_frames: false,
            pixels: BTreeMap::new(),
            wheel_pending: 0,
            expected: Vec::new(),
            predict_ok: false,
            wheel_call: None,
            wheel_dx: 0,
            wheel_dy: 0,
            wheel_x: 0.0,
            wheel_y: 0.0,
            told_wheel: false,
            cursor_busy: false,
            cursor: "default".to_owned(),
            press_at: 0.0,
            press_x: 0.0,
            press_y: 0.0,
            press_button: 0,
            clicks: 0,
            title_shown: String::new(),
            parent: 0,
            parent_checked: 0.0,
            message: None,
            tmux_viewers: None,
            text: None,
            upload_errors: 0,
            perf: None,
        }
    }
}

/// PIXEL_DISPLAY_SCALE, else the backing scale of the display under the terminal, else 1.
pub fn display_scale(plat: &dyn Plat, env: &dyn Env, terminal: Winsize) -> f64 {
    if let Some(set) = env.var_non_empty("PIXEL_DISPLAY_SCALE") {
        let scale = set.parse().unwrap_or(0.0);
        if (0.5..=8.0).contains(&scale) {
            return scale;
        }
    }
    let found = plat.display_scale(terminal);
    if found >= 0.5 { found } else { 1.0 }
}

impl App<'_> {
    /// Takes the terminal: raw mode, modes, probes, signals and the owner check. Fails when there is no terminal to
    /// take.
    pub fn start_screen(&mut self) -> Result<(), Errno> {
        let web = self.sys.web;
        let (plat, env) = (self.sys.plat, self.sys.env);
        let now = web.now_ms();
        self.screen.term.enter(self.sys, now)?;
        self.screen.active = true;
        self.measure_scale();
        self.screen.parent = plat.ppid();
        self.screen.parent_checked = now;
        if let Some(path) = env.var_non_empty("TMDR_PERF_LOG") {
            self.screen.perf = plat.log_open(&path);
        }
        self.screen.ahead.configure(env);
        self.screen.flat = env.var_non_empty("TMDR_FLAT").is_some();
        self.screen.verify = env.var_non_empty("TMDR_VERIFY_BANDS").is_some();
        self.screen.debug_frames = self.debug && env.var_non_empty("TMDR_DEBUG_FRAMES").is_some();
        if let Some(fd) = self.screen.term.fd {
            web.watch_fd(fd, TTY_TOKEN);
        }
        for signo in [SIGTERM, SIGHUP, SIGINT, SIGWINCH] {
            // Without the watch the signal does what it does to any program.
            let _ = plat.watch_signal(signo);
        }
        self.apply_size();
        if self.screen.term.is_stream() {
            self.fit_text(self.screen.term.cell().1);
        }
        let stand_in = Winsize { cols: 80, rows: 24, px_w: 640, px_h: 384 };
        // Rex does not tell a block's program that it runs in Rex.
        let in_rex = self.screen.term.is_stream() || env.var_non_empty("REX_BLOCK").is_some();
        self.screen.stand_in = in_rex && self.screen.term.size == stand_in;
        Ok(())
    }

    fn measure_scale(&mut self) {
        self.screen.scale = display_scale(self.sys.plat, self.sys.env, self.screen.term.size);
        self.sys.web.set_scale(self.screen.scale);
    }

    /// Appends `<ms> <line>` to the TMDR_PERF_LOG file, if there is one. The clock is mach_absolute_time in ms, the
    /// same clock as Python's time.monotonic, so scripts/perf can line it up with what the pty saw.
    pub fn perf(&self, line: impl FnOnce() -> String) {
        let Some(log) = self.screen.perf else { return };
        let line = line();
        // A log that cannot be written is no reason to stop a preview.
        let _ = self.sys.plat.write_all(log, format!("{} {line}\n", float(self.sys.web.now_ms())).as_bytes());
    }

    /// The page's text grows and shrinks with the terminal's, whose cells are now `cell_h` pixels high. That is also
    /// right when the terminal moves to a display with another scale: its text keeps its size to the eye.
    fn fit_text(&mut self, cell_h: u32) {
        if cell_h == 0 {
            return;
        }
        let Some((first, scale)) = self.screen.text else {
            self.screen.text = Some((cell_h, self.screen.scale));
            return;
        };
        let fitting = scale * f64::from(cell_h) / f64::from(first);
        // Cells have whole pixels, so a display with half the scale may halve them only nearly. A whole scale is also
        // the one that scrolls fast.
        let whole = fitting.round();
        let near = whole >= 1.0 && (fitting - whole).abs() <= whole * 0.04;
        let scale = if near { whole } else { fitting }.clamp(0.5, 8.0);
        if scale == self.screen.scale {
            return;
        }
        self.screen.scale = scale;
        self.sys.web.set_scale(scale);
        // The pane is laid out anew, also when it has as many pixels as before.
        self.screen.pane_w = 0;
        self.screen.change = true;
        self.screen.aligned = false;
    }

    /// Sizes the page view to the pane: CSS size = pane pixels / scale. Only a change resizes. A pane an odd number of
    /// pixels wide keeps its last column empty: a snapshot of 2737 pixels for 1368 CSS pixels would be resampled, and
    /// its rows would be no document rows that a scroll can move.
    pub fn apply_size(&mut self) {
        let px_w = self.screen.term.pixels_wide();
        let px_h = self.screen.term.pixels_high();
        if px_w == 0 || px_h == 0 {
            return;
        }
        if px_w == self.screen.pane_w && px_h == self.screen.pane_h {
            return;
        }
        if std::mem::take(&mut self.screen.stand_in) {
            // The cells of a stand-in size are nobody's.
            self.measure_scale();
            self.screen.text = None;
        }
        self.screen.pane_w = px_w;
        self.screen.pane_h = px_h;
        let scale = self.screen.scale;
        let css = |px: u32| ((f64::from(px) / scale).floor() as u32).max(1);
        self.page_size = ViewSize { css_w: css(px_w), css_h: css(px_h) };
        let k = scale.floor();
        self.screen.px_w = if k == scale && k >= 1.0 { self.page_size.css_w * k as u32 } else { px_w };
        self.screen.ahead.disturb(self.sys.web.now_ms(), true);
        if let Some(page) = self.page {
            self.sys.web.resize(page, self.page_size);
        }
        if self.screen.painted {
            self.screen.dirty = true;
        }
    }

    /// What the page said about itself: its offset (unless `position` is false: wheel answers are still on their way,
    /// and the last of them says where the page is; anything sent before it may be older than the ticks already shown),
    /// the pinned header's bottom, the largest offset, an open popover, the animated images.
    fn page_state(&mut self, json: &str, position: bool, now: f64) {
        let num = |key| json_field_f64(json, key, 0.0);
        let screen = &mut self.screen;
        if position {
            screen.sx = num("sx");
            screen.sy = num("sy");
        }
        screen.pin_css = num("pin");
        screen.float_css = CssBox { x: num("fx"), y: num("fy"), w: num("fw"), h: num("fh") };
        screen.max_sy = num("max");
        screen.popover = json_field_bool(json, "pop");
        screen.film.rows = CssRows { y0: num("ay0"), y1: num("ay1") };
        screen.film.every = num("every");
        screen.film.round = num("loop");
        screen.film.changed = now;
    }

    /// The page painted (page.js's dirt). `kind` says what changed: "scroll" the root scroller only, which needs no
    /// frame once one shows that offset; "rows" the rows y0 to y1 of the view and nothing else; else anything.
    pub fn page_dirt(&mut self, json: &str) {
        let web = self.sys.web;
        let kind = json_field_str(json, "kind");
        let scroll = kind == "scroll";
        let rows = kind == "rows";
        self.page_state(json, self.screen.wheel_pending == 0, web.now_ms());
        if rows {
            self.rows_changed(json);
        } else if !scroll {
            self.screen.dirty = true;
            self.screen.change = true;
        }
        // A scroll the page reports is one no wheel call made: a key, a link, a selection. It may still be moving.
        if !rows {
            self.screen.ahead.disturb(web.now_ms(), !scroll);
        }
        self.screen.painted = true;
        self.screen.trailing = true;
        self.screen.last_dirt = web.now_ms();
    }

    /// Rows y0 to y1 of the view changed and nothing else did: a frame of those on screen. Rows of the document are kept
    /// as such, since a scroll may come before that frame; those of an open popover, the pinned header or what floats
    /// below it stay where they are in the pane.
    fn rows_changed(&mut self, json: &str) {
        let rows = CssRows { y0: json_field_f64(json, "y0", 0.0), y1: json_field_f64(json, "y1", 0.0) };
        if rows.none() {
            return;
        }
        let k = f64::from(self.whole_scale());
        let screen = &mut self.screen;
        screen.dirty = true;
        let y = json_field_f64(json, "sy", 0.0);
        let float = CssRows { y0: screen.float_css.y, y1: screen.float_css.y + screen.float_css.h };
        if screen.popover || rows.y0 < screen.pin_css || !rows.shared(float).none() {
            screen.part_pane = screen.part_pane.join(rows);
        }
        if screen.popover {
            return;
        }
        let doc = CssRows { y0: rows.y0 + y, y1: rows.y1 + y };
        screen.part_doc = screen.part_doc.join(doc);
        // A strip on its way may hold them as they were.
        let strip = &mut screen.ahead;
        let strip_end = strip.doc + i64::from(strip.rows);
        if strip.request.is_some() && doc.y0 * k < strip_end as f64 && (strip.doc as f64) < doc.y1 * k {
            strip.generation += 1;
        }
    }

    /// The page view leaves its document (a link, history, a reload, the page cache): no frame until page.present.
    pub fn hold_frames(&mut self) {
        let web = self.sys.web;
        if !self.screen.held {
            self.screen.held_since = web.now_ms();
        }
        self.screen.held = true;
        // Another document: nothing the terminal holds shows its rows, until a diff frame of it.
        self.screen.change = true;
        self.screen.aligned = false;
        self.screen.film = Film::default();
        self.screen.ahead.disturb(web.now_ms(), true);
    }

    /// The engine laid the new document out, tabs and all: show it.
    pub fn present_page(&mut self) {
        self.screen.held = false;
        self.screen.painted = true;
        self.screen.dirty = true;
        self.screen.trailing = true;
        self.screen.last_dirt = self.sys.web.now_ms();
    }

    /// pageNative.pointer's answer: the CSS cursor, mirrored with OSC 22. None when the call failed.
    pub fn cursor_answer(&mut self, json: Option<&str>) {
        self.screen.cursor_busy = false;
        let shape = json.map(json_string).unwrap_or_default();
        if shape.is_empty() || shape == self.screen.cursor {
            return;
        }
        self.screen.term.write(self.sys.plat, &format!("\x1b]22;{shape}\x1b\\"));
        self.screen.cursor = shape;
    }

    pub fn selection_answer(&mut self, json: &str) {
        let text = json_string(json);
        if !text.is_empty() {
            self.copy_text(&text);
        }
    }

    pub fn set_title(&mut self, title: &str) {
        self.title = title.to_owned();
        self.show_title();
    }

    fn show_title(&mut self) {
        if !self.screen.active || self.title == self.screen.title_shown {
            return;
        }
        self.screen.title_shown.clone_from(&self.title);
        let clean: String = self.title.chars().filter(|c| !c.is_ascii_control()).collect();
        self.screen.term.write(self.sys.plat, &format!("\x1b]2;{clean}\x1b\\"));
    }

    pub fn copy_text(&mut self, text: &str) {
        if self.mode == Mode::Selftest {
            self.log(&format!("clipboard.write {} bytes", text.len()));
            return;
        }
        if self.sys.plat.clipboard_write(text).is_err() {
            self.screen.term.to_clipboard(self.sys.plat, text);
        }
    }

    /// The terminal has bytes: decode and route them.
    pub fn terminal_readable(&mut self) {
        let now = self.sys.web.now_ms();
        if !self.screen.term.read_all(self.sys.plat, now) {
            self.exit.get_or_insert(0);
            return;
        }
        self.decode_terminal(Quiet::No);
    }

    fn decode_terminal(&mut self, quiet: Quiet) {
        for input in self.screen.term.decode(quiet) {
            self.on_input(input);
        }
        self.send_wheel();
    }

    pub fn terminal_resized(&mut self) {
        if !self.screen.active {
            return;
        }
        if let Some(size) = self.screen.term.fd.and_then(|fd| self.sys.plat.tty_size(fd).ok()) {
            self.screen.term.size = size;
        }
        self.apply_size();
        self.screen.term.write(self.sys.plat, ASK_CELL_SIZE);
    }

    fn on_input(&mut self, input: Input) {
        let sys = self.sys;
        match input {
            Input::ImageReply { id, ok } => match id {
                PROBE_ID => self.screen.term.graphics_ok = ok,
                SHM_PROBE_ID => self.screen.term.shm_ok = ok,
                FILE_PROBE_ID => self.screen.term.file_ok = ok,
                LAST_PROBE_ID => self.probe_finished(),
                // The strip taken ahead is in the terminal, or was refused.
                _ if self.ahead_reply(id, ok) => {}
                _ => {
                    if !self.screen.presenter.acked(sys.plat, id) && !ok {
                        self.screen.upload_errors += 1;
                        if self.debug {
                            sys.stdio.print_err(&format!("tmdr: the terminal refused image {id}"));
                        }
                    }
                }
            },
            Input::DeviceAttrs => self.device_attrs(),
            Input::Status => {
                self.screen.presenter.acked(sys.plat, TMUX_ACK);
            }
            Input::Foreground { rgb } => self.screen.term.reported.foreground = Some(rgb),
            Input::Background { rgb } => self.screen.term.reported.background = Some(rgb),
            Input::Palette { index, rgb } => {
                if let Some(color) = self.screen.term.reported.palette.get_mut(index as usize) {
                    *color = Some(rgb);
                }
            }
            Input::ModeReport { mode, value } => {
                let known = value == 1 || value == 2;
                if mode == 2031 && known {
                    self.screen.term.write(sys.plat, "\x1b[?2031h");
                }
                if mode == 1016 && known {
                    self.screen.term.pixels = true;
                    self.screen.term.write(sys.plat, "\x1b[?1016h");
                }
            }
            Input::KittyFlags { .. } => self.screen.term.kitty_keys = true,
            Input::SchemeChanged { .. } => self.ask_colors(),
            Input::InbandSize { rows, cols, px_h, px_w } => {
                self.screen.term.size = Winsize { cols, rows, px_w, px_h };
                // First, for the cells of a stand-in size do not count.
                self.apply_size();
                if self.screen.term.is_stream() {
                    self.fit_text(self.screen.term.cell().1);
                    self.apply_size();
                    // Rex tells a plugin the size it has already when everything is to be drawn again.
                    self.screen.presenter.forget_shown();
                } else {
                    self.screen.term.write(sys.plat, ASK_CELL_SIZE);
                }
            }
            Input::CellSize { w, h } => {
                self.screen.term.cell_w = w;
                self.screen.term.cell_h = h;
                // The size of a socket's terminal has whole cells and says theirs.
                if !self.screen.term.is_stream() {
                    self.fit_text(h);
                }
                self.apply_size();
            }
            Input::WindowSize { .. } => {}
            Input::Key { code, mods, kind, text } => self.on_key(code, mods, kind, &text),
            Input::Mouse { kind, button, x, y, mods, .. } => self.on_mouse(kind, button, x, y, mods),
            Input::Wheel { x, y, dx, dy, .. } => {
                self.perf(|| format!("wheel dx={dx} dy={dy}"));
                (self.screen.wheel_x, self.screen.wheel_y) = self.css_point(x, y);
                self.screen.wheel_dx += dx;
                self.screen.wheel_dy += dy;
            }
            Input::Paste { text } => {
                if let Some(page) = self.page {
                    sys.web.insert_text(page, &text);
                }
            }
            Input::Focus { gained } => {
                if gained {
                    // No report comes when one dark theme replaces another, and a theme is mostly picked outside the
                    // pane.
                    self.ask_colors();
                } else if let Some(page) = self.page {
                    let gone =
                        PointerInput { kind: PointerKind::Leave, button: 0, clicks: 0, mods: 0, x: -1.0, y: -1.0 };
                    sys.web.pointer(page, gone);
                }
            }
        }
    }

    /// Starts a colour round, unless one is under way.
    fn ask_colors(&mut self) {
        if self.screen.term.colors_round {
            return;
        }
        self.screen.term.colors_round = true;
        self.screen.term.reported = Colors::UNREPORTED;
        self.screen.term.asked_at = self.sys.web.now_ms();
        self.screen.term.write(self.sys.plat, &format!("{}\x1b[c", color_queries()));
    }

    /// DA1 ends a round of queries: the probe at start (outside tmux), and each colour round.
    fn device_attrs(&mut self) {
        if !self.screen.term.tmux {
            self.probe_finished();
        }
        if self.exit.is_some() {
            return;
        }
        self.colors_answered();
    }

    /// Every probe reply that will come has come: the medium is chosen, and a terminal with no graphics ends the run.
    fn probe_finished(&mut self) {
        if self.screen.term.probe != Probe::Waiting {
            return;
        }
        self.screen.term.probes_done(self.sys.plat);
        // TMDR_MEDIUM=shm|file|direct forces a medium, to test each one in a terminal that has them all.
        match self.sys.env.var_non_empty("TMDR_MEDIUM").as_deref() {
            Some("shm") => self.screen.term.medium = Medium::Shm,
            Some("file") => self.screen.term.medium = Medium::File,
            Some("direct") => self.screen.term.medium = Medium::Direct,
            _ => {}
        }
        if self.screen.term.probe == Probe::Unsupported {
            // A tmux that blocks images was refused before the terminal was taken (cli); here the terminal outside did
            // not answer the query, as src/cli.ts reports it.
            self.screen.message = Some(NO_GRAPHICS_MESSAGE);
            self.exit.get_or_insert(1);
            return;
        }
        if self.screen.term.tmux {
            self.screen.presenter.use_cells(cell_image_id(self.sys.plat.pid()));
        }
    }

    /// The colour round ended: the first one answers the engine's ready call, a later one that differs reloads the
    /// page.
    fn colors_answered(&mut self) {
        if !self.screen.term.colors_round {
            return;
        }
        self.screen.term.colors_round = false;
        let reported = self.screen.term.reported;
        if !self.colors_known {
            self.colors = reported;
            self.colors_known = true;
            self.answer_ready();
            return;
        }
        if reported != self.colors {
            self.colors = reported;
            self.tells.push(Tell::ColorsChanged { colors: reported });
        }
    }

    /// A terminal cell or pixel position as CSS pixels in the page.
    fn css_point(&self, x: u32, y: u32) -> (f64, f64) {
        let (x, y, scale) = (f64::from(x), f64::from(y), self.screen.scale);
        if self.screen.term.pixels {
            return (x / scale, y / scale);
        }
        let (cw, ch) = self.screen.term.cell();
        let (cw, ch) = (f64::from(cw), f64::from(ch));
        ((x * cw + cw / 2.0) / scale, (y * ch + ch / 2.0) / scale)
    }

    fn on_key(&mut self, code: u32, mods: u8, kind: KeyKind, text: &str) {
        let web = self.sys.web;
        let Some(page) = self.page else { return };
        if kind == KeyKind::Release {
            return;
        }
        // Cmd arrives only with Kitty's keyboard protocol. Elsewhere alt stands in for it.
        let cmd = mods & MOD_SUPER != 0 || mods == MOD_ALT && !self.screen.term.kitty_keys;
        if cmd && code == u32::from('a') {
            // A menu does this in other programs, and this one has none.
            let request = self.new_request();
            web.eval(page, World::Isolated, Eval::Run, "document.execCommand('selectAll')", request);
            return;
        }
        // cmd+c on macOS, ctrl+shift+c on Linux.
        let copies = cmd || mods & (MOD_CTRL | MOD_ALT | MOD_SHIFT) == MOD_CTRL | MOD_SHIFT;
        if copies && code == u32::from('c') {
            let request = self.await_reply(Awaiting::Selection);
            let script = "globalThis.pageNative ? pageNative.selection() : String(getSelection())";
            web.eval(page, World::Isolated, Eval::Answer, script, request);
            return;
        }
        match self.keys.verdict(code, mods, kind) {
            Verdict::Quit => {
                self.exit.get_or_insert(0);
            }
            Verdict::Older => self.tells.push(Tell::Command { command: "older" }),
            Verdict::Newer => self.tells.push(Tell::Command { command: "newer" }),
            Verdict::ToPage => {
                let repeat = kind == KeyKind::Repeat;
                let text = if mods & (MOD_CTRL | MOD_ALT | MOD_SUPER) != 0 { "" } else { text };
                web.key(page, KeyInput { up: false, code, mods, repeat, text });
                web.key(page, KeyInput { up: true, code, mods, repeat: false, text });
                self.screen.ahead.disturb(web.now_ms(), false);
                self.tells.push(Tell::Input { kind: "rawKeyDown" });
            }
        }
    }

    fn on_mouse(&mut self, kind: MouseKind, button: u8, x: u32, y: u32, mods: u8) {
        let web = self.sys.web;
        let Some(page) = self.page else { return };
        let (x, y) = self.css_point(x, y);
        let now = web.now_ms();
        let pointer = |kind, button: u8, clicks| {
            web.pointer(page, PointerInput { kind, button: button.into(), clicks, mods, x, y });
        };
        match kind {
            MouseKind::Press => {
                let screen = &mut self.screen;
                let near = (x - screen.press_x).abs() <= CLICK_PX && (y - screen.press_y).abs() <= CLICK_PX;
                let again = near && button == screen.press_button && now - screen.press_at <= CLICK_MS;
                screen.clicks = if again { screen.clicks + 1 } else { 1 };
                screen.press_at = now;
                screen.press_x = x;
                screen.press_y = y;
                screen.press_button = button;
                screen.ahead.pressed = true;
                pointer(PointerKind::Down, button, screen.clicks);
            }
            MouseKind::Release => {
                self.screen.ahead.pressed = false;
                self.screen.ahead.disturb(now, false);
                pointer(PointerKind::Up, button, self.screen.clicks.max(1));
                self.tells.push(Tell::Input { kind: "mouseUp" });
            }
            MouseKind::Drag => pointer(PointerKind::Drag, button, 0),
            MouseKind::Move => {
                pointer(PointerKind::Move, 0, 0);
                if !self.screen.cursor_busy {
                    self.screen.cursor_busy = true;
                    let request = self.await_reply(Awaiting::Cursor);
                    let script =
                        format!("globalThis.pageNative ? pageNative.pointer({}, {}) : \"default\"", float(x), float(y));
                    web.eval(page, World::Isolated, Eval::Answer, &script, request);
                }
            }
        }
    }

    /// Whether the next wheel tick can be drawn before the page answers: a vertical tick of the root scroller, which
    /// the last answers agreed with, with bands to move and the layout known.
    fn can_predict(&self, dx: i32) -> bool {
        let screen = &self.screen;
        dx == 0
            && screen.predict_ok
            && !screen.popover
            && screen.bands.valid
            && !screen.held
            && screen.painted
            && screen.presenter.cells.is_none()
            && !screen.flat
            && self.whole_scale() > 0
    }

    /// Whether `sy` is where the page will be once it ran the wheel calls sent so far: none waits for its answer, or
    /// the last one was predicted. If not, a snapshot shows the page at an offset only the answer will tell.
    pub fn offset_known(&self) -> bool {
        self.screen.wheel_pending == 0 || self.screen.expected.last().is_some_and(Option::is_some)
    }

    /// The wheel ticks of this read as one scroll. The call goes this turn, after any still on their way (WebKit runs
    /// them in order); when the scroll can be predicted the offset it will leave becomes the one to show, so the frame
    /// for it goes out this turn, before the answer. A frame that needs a snapshot sends the call first, so the
    /// snapshot comes after the scroll in WebKit's queue; one that only moves bands goes to the terminal before the
    /// call.
    fn send_wheel(&mut self) {
        if self.page.is_none() {
            return;
        }
        let dx = std::mem::take(&mut self.screen.wheel_dx);
        let dy = std::mem::take(&mut self.screen.wheel_dy);
        if dx == 0 && dy == 0 {
            return;
        }
        let mut expected = None;
        if self.can_predict(dx) && self.offset_known() {
            let sy = (self.screen.sy + f64::from(dy)).max(0.0).min(self.screen.max_sy.max(0.0));
            expected = Some(sy);
            self.screen.sy = sy;
        }
        self.screen.wheel_pending += 1;
        self.screen.expected.push(expected);
        self.flush_wheel();
        let request = self.await_reply(Awaiting::Wheel);
        let (x, y) = (float(self.screen.wheel_x), float(self.screen.wheel_y));
        let script = format!(
            "globalThis.pageNative ? pageNative.wheel({x}, {y}, {dx}, {dy}) : (scrollBy({dx}, {dy}), {{ sx: scrollX, sy: scrollY, scroll: true }})"
        );
        self.screen.wheel_call = Some((request, script));
        if !self.screen.told_wheel {
            self.screen.told_wheel = true;
            self.tells.push(Tell::Input { kind: "mouseWheel" });
        }
    }

    /// Sends the wheel call of this turn, if it has not gone yet.
    pub fn flush_wheel(&mut self) {
        let Some((request, script)) = self.screen.wheel_call.take() else { return };
        if let Some(page) = self.page {
            self.sys.web.eval(page, World::Isolated, Eval::Now, &script, request);
        }
    }

    /// pageNative.wheel answered. A prediction it confirms needs nothing; one it does not, or a tick that moved a
    /// scroller other than the root, makes the next frame show what the page says.
    pub fn wheel_answer(&mut self, ok: bool, json: &str) {
        let web = self.sys.web;
        self.screen.wheel_pending = self.screen.wheel_pending.saturating_sub(1);
        self.perf(|| format!("wheel-answer {json} pending={}", self.screen.wheel_pending));
        let expected = if self.screen.expected.is_empty() { None } else { self.screen.expected.remove(0) };
        if !ok {
            self.screen.predict_ok = false;
            self.screen.dirty = true;
            self.screen.change = true;
            return;
        }
        // The view answers before its document is there; what it says is not the page's.
        if !self.screen.painted {
            return;
        }
        let actual = json_field_f64(json, "sy", 0.0);
        let last = self.screen.wheel_pending == 0;
        let root = json_field_bool(json, "scroll");
        if !root {
            // A nested scroller moved: its rows changed, here and in any cached image of them.
            self.page_state(json, last, web.now_ms());
            self.rows_changed(json);
            self.screen.predict_ok = false;
            if expected.is_some() {
                self.drop_prediction();
            }
        } else if let Some(expected) = expected.filter(|expected| *expected != actual) {
            self.perf(|| format!("wheel-mispredicted expected={} actual={}", float(expected), float(actual)));
            self.screen.predict_ok = false;
            self.page_state(json, last, web.now_ms());
            self.drop_prediction();
        } else {
            self.screen.predict_ok = true;
            self.page_state(json, last, web.now_ms());
        }
        self.screen.trailing = true;
        self.screen.last_dirt = web.now_ms();
    }

    /// A predicted tick went elsewhere. Rows taken for it were kept as those of the predicted offset, and so were those
    /// of the ticks predicted from there: no scroll uses them, and until the last answer nobody knows where the page
    /// is.
    fn drop_prediction(&mut self) {
        self.screen.expected.fill(None);
        self.screen.dirty = true;
        self.screen.change = true;
    }

    /// The screen's timers: a cut-off sequence, the probe timeout, the owner check and the frame.
    pub fn screen_tick(&mut self, now: f64) {
        if !self.screen.active {
            return;
        }
        self.screen.told_wheel = false;
        let term = &self.screen.term;
        let quiet_ms = now - term.last_read;
        if !term.input.is_empty() && quiet_ms >= INPUT_SETTLE_MS && !term.owes_replies(now) {
            self.decode_terminal(if quiet_ms >= INPUT_GIVE_UP_MS { Quiet::Long } else { Quiet::Short });
        }
        let term = &self.screen.term;
        if term.probe == Probe::Waiting && now - term.probe_started > PROBE_TIMEOUT_MS {
            self.probe_finished();
            if self.exit.is_none() && !self.colors_known {
                self.screen.term.colors_round = true;
                self.colors_answered();
            }
        }
        if self.screen.term.asks_again_in(now).is_some_and(|wait| wait <= 0.0) {
            self.screen.term.tmux_asked = now;
            self.screen.term.write(self.sys.plat, &self.screen.term.tmux_queries);
        }
        if now - self.screen.parent_checked >= PARENT_CHECK_MS {
            self.look_at_tmux();
            self.screen.parent_checked = now;
            if self.sys.plat.ppid() != self.screen.parent {
                self.exit.get_or_insert(0);
            }
        }
        self.show_title();
        self.frame(now);
        self.flush_wheel();
        self.take_ahead(now);
    }

    /// tmux drops the images of a pane that no terminal shows. When one shows it again, or another one does, the last
    /// frame goes once more.
    fn look_at_tmux(&mut self) {
        let presenter = &mut self.screen.presenter;
        if presenter.cells.is_none() || presenter.ack.is_some() {
            return;
        }
        let pane = self.sys.env.var_non_empty("TMUX_PANE").unwrap_or_default();
        let Some(viewers) = tmux_viewers(self.sys.process, &pane) else { return };
        let before = self.screen.tmux_viewers.replace(viewers);
        if before.is_some() && before != self.screen.tmux_viewers && !viewers.is_none() {
            presenter.lost = true;
            presenter.front.clear();
            presenter.front_w = 0;
        }
    }

    /// A frame is due and the pane may still get its own size.
    pub fn waits_for_size(&self, now: f64) -> bool {
        self.screen.stand_in && self.screen.size_wait_since.is_some_and(|since| now - since < SIZE_WAIT_MS)
    }

    /// Milliseconds until the screen needs a turn.
    pub fn screen_deadline(&self, now: f64) -> f64 {
        let screen = &self.screen;
        if !screen.active {
            return 1000.0;
        }
        let mut wait = PARENT_CHECK_MS - (now - screen.parent_checked);
        if !screen.term.input.is_empty() {
            wait = wait.min(INPUT_SETTLE_MS);
        }
        if screen.term.probe == Probe::Waiting {
            wait = wait.min(PROBE_TIMEOUT_MS - (now - screen.term.probe_started));
        }
        if let Some(due) = screen.term.asks_again_in(now) {
            wait = wait.min(due);
        }
        if screen.held {
            wait = wait.min(HOLD_MAX_MS - (now - screen.held_since) + 1.0);
        }
        if let Some(since) = screen.size_wait_since.filter(|_| self.waits_for_size(now)) {
            return wait.min(SIZE_WAIT_MS - (now - since)).max(0.0);
        }
        if let Some(wake) = screen.ahead.wake.filter(|wake| *wake > now) {
            wait = wait.min(wake - now);
        }
        // No frame goes before the last one's ack, which wakes the loop by itself, or its timeout.
        if screen.presenter.ack.is_some() {
            wait = wait.min(screen.presenter.ack_timeout() - (now - screen.presenter.ack_since));
        } else {
            if screen.trailing {
                wait = wait.min(TRAILING_MS - (now - screen.last_dirt));
            }
            if screen.dirty {
                wait = wait.min(5.0);
            }
            if self.film_waits(now) {
                wait = wait.min(screen.film.next - now);
            }
        }
        wait.max(0.0)
    }

    /// Reads what the terminal still answers, or the shell would get it as typed text. The terminal may also not have
    /// read the last frame from shared memory yet.
    fn hear_replies(&mut self) {
        let (web, plat) = (self.sys.web, self.sys.plat);
        let end = web.now_ms() + LAST_REPLIES_MS;
        while self.screen.presenter.ack.is_some() || self.screen.ahead.ack.is_some() || self.screen.term.colors_round {
            let now = web.now_ms();
            if now >= end {
                return;
            }
            web.wait((end - now) as u32 + 1);
            web.next_event();
            if !self.screen.term.read_all(plat, now) {
                return;
            }
            for input in self.screen.term.decode(Quiet::No) {
                match input {
                    Input::ImageReply { id, ok } if !self.ahead_reply(id, ok) => {
                        self.screen.presenter.acked(plat, id);
                    }
                    Input::Status => {
                        self.screen.presenter.acked(plat, TMUX_ACK);
                    }
                    Input::DeviceAttrs => self.screen.term.colors_round = false,
                    _ => {}
                }
            }
        }
    }

    /// Gives the terminal back: the reset bytes and the tty's settings, then the message, if any.
    pub fn leave_screen(&mut self) {
        if !self.screen.active {
            return;
        }
        let plat = self.sys.plat;
        if let Some(log) = self.screen.perf.take() {
            plat.close(log);
        }
        self.sys.web.peek_stop();
        if self.screen.term.hand_back(plat) {
            self.hear_replies();
        }
        self.screen.ahead.release(plat);
        self.screen.presenter.release(plat);
        self.screen.term.leave(plat);
        self.screen.active = false;
        if let Some(message) = self.screen.message {
            self.sys.stdio.print_err(&format!("terminal-markdown-render: {message}"));
        }
    }
}
