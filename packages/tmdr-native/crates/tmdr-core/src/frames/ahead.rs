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

use super::bands::{Missing, Run, run_segs};
use super::present::{ACK_TIMEOUT_MS, Pixels, Upload, push_apc, push_frees};
use crate::app::App;
use crate::sys::{Env, FrameInfo, OwnedSlot, Peek, PeekShot, Plat, Rect, RequestId};
use crate::term::session::{Probe, b64};
use crate::term::{ImageId, Medium};
use crate::text::float;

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
        let set = env.var_non_empty("TMDR_AHEAD");
        self.off = set.as_deref() == Some("0");
        self.inline_too = set.as_deref() == Some("1");
    }

    /// Something changed the page or may be moving it. `stale`: the cached rows are no longer the page's.
    pub fn disturb(&mut self, now: f64, stale: bool) {
        self.disturbed = now;
        if stale {
            self.generation += 1;
        }
    }

    /// Removes the objects of strips the terminal may not have read, on the way out.
    pub fn release(&mut self, plat: &dyn Plat) {
        if !self.shm.is_empty() {
            self.sent = Upload { name: std::mem::take(&mut self.shm), shm: true };
        }
        self.sent.remove(plat, OwnedSlot::AheadSent);
        self.taken.remove(plat, OwnedSlot::AheadTaken);
    }
}

impl App<'_> {
    /// Asks for the next strip, if there is one to take and the page and the terminal are still.
    pub fn take_ahead(&mut self, now: f64) {
        let plat = self.sys.plat;
        self.screen.ahead.wake = None;
        if self.screen.ahead.ack.is_some() && now - self.screen.ahead.ack_since > ACK_TIMEOUT_MS {
            // The terminal may not hold the strip: start again from one whole image.
            self.screen.ahead.ack = None;
            self.screen.ahead.sent.remove(plat, OwnedSlot::AheadSent);
            self.reset_bands();
            self.screen.dirty = true;
        }
        let Some(page) = self.page else { return };
        let screen = &self.screen;
        let ahead = &screen.ahead;
        if ahead.request.is_some() || ahead.ack.is_some() || ahead.off || ahead.pressed {
            return;
        }
        if self.exit.is_some() || screen.term.probe != Probe::Supported {
            return;
        }
        if screen.term.medium == Medium::Direct && !ahead.inline_too {
            return;
        }
        let presenter = &screen.presenter;
        if presenter.ack.is_some() || presenter.misses > 0 || presenter.cells.is_some() || screen.flat {
            return;
        }
        if !screen.bands.valid || !screen.aligned {
            return;
        }
        if screen.held || !screen.painted || screen.dirty || screen.change || screen.popover {
            return;
        }
        if now - ahead.disturbed < QUIET_MS {
            self.screen.ahead.wake = Some(ahead.disturbed + QUIET_MS);
            return;
        }
        let k = self.whole_scale();
        if k == 0 {
            return;
        }
        let kk = i64::from(k);
        let h = screen.bands.h;
        let top = screen.bands.top();
        if h < top + 6 * MARGIN_CSS * k {
            return;
        }
        let strip = STRIP_ROWS.min((h - top) / 2) / k * k;
        let max_css = screen.max_sy.max(0.0).floor() as i64;
        let window = screen.bands.window(max_css * kk, strip);
        let Some(Missing { doc: from, rows }) = screen.bands.missing(window) else { return };
        // Whole CSS pixels.
        let doc = from / kk * kk;
        let end = (from + i64::from(rows) + kk - 1) / kk * kk;
        // The page goes where the strip and its margin lie below what is pinned or floats, or as near as it can.
        let margin = MARGIN_CSS * k;
        let y_css = ((doc - i64::from(top.max(margin))) / kk).max(0).min(max_css);
        let y = y_css * kk;
        let row = (doc - y) as u32;
        // At the document's end the strip ends with the pane; anywhere else its margin does.
        let room = i64::from(h) - i64::from(row) - if y_css < max_css { i64::from(margin) } else { 0 };
        let len = (end - doc).min(room);
        if len <= 0 || row < screen.bands.pin {
            return;
        }
        let rows = len as u32;
        if !screen.bands.room(window, rows, self.cache_budget().saturating_sub(self.film_reserve())) {
            return;
        }
        let mut shm = String::new();
        if screen.term.medium == Medium::Shm {
            let object = Upload { name: self.screen.presenter.shm_name(plat), shm: true };
            object.own(plat, OwnedSlot::AheadSent);
            shm = object.name;
        }
        let request = self.new_request();
        let ahead = &mut self.screen.ahead;
        ahead.request = Some(request);
        ahead.asked_generation = ahead.generation;
        ahead.doc = doc;
        ahead.rows = rows;
        ahead.y = y;
        ahead.asked = now;
        ahead.shm = shm;
        let skip = margin.min(row);
        let below = margin.min(h - row - rows);
        let sprite = self.screen.sprite;
        let peek = Peek {
            rect: Rect { x: 0, y: ((row - skip) / k) as i32, w: self.page_size.css_w, h: (skip + rows + below) / k },
            px_w: self.screen.bands.w,
            skip,
            rows,
            x0: sprite.x0,
            x1: sprite.x1,
            before: &format!("globalThis.pageNative ? pageNative.peek({y_css}) : -1"),
            after: "globalThis.pageNative ? pageNative.unpeek() : -1",
            shm: &self.screen.ahead.shm,
            request,
        };
        self.sys.web.peek(page, peek);
    }

    /// The strip came: into the model and to the terminal, unless something it was taken from is gone.
    pub fn peeked(&mut self, request: RequestId, ok: bool, shm: bool, json: &str) {
        if self.screen.ahead.request != Some(request) {
            return;
        }
        let (web, plat) = (self.sys.web, self.sys.plat);
        let started = web.now_ms();
        let cpu0 = plat.cpu_ms();
        self.screen.ahead.request = None;
        let mut object = Upload { name: std::mem::take(&mut self.screen.ahead.shm), shm: true };
        let rows = self.screen.ahead.rows;
        let y = self.screen.ahead.y;
        let w = self.screen.bands.w;
        let len = w as usize * rows as usize * 4;
        let mut hashes = vec![0; rows as usize];
        let mut masked = vec![0; rows as usize];
        let mut pixels = Vec::new();
        if !shm || self.screen.verify || self.screen.debug_frames {
            pixels.resize(len, 0);
        }
        let (mut rc, mut info) = (-1, FrameInfo::default());
        if ok {
            let shot = PeekShot { hashes: &mut hashes, masked: &mut masked, rgba: &mut pixels };
            (rc, info) = match web.peek_take(request, shot) {
                Ok(info) => (0, info),
                Err(failed) => (failed.code, failed.info),
            };
        }
        // Both scripts must have seen the offset asked for: nothing else moved the page around the snapshot.
        let at = match self.whole_scale() {
            0 => -1,
            k => y / i64::from(k),
        };
        let right = rc == 0 && info.width == w && info.height == rows && json == format!("[{at},{at}]");
        let current = self.screen.ahead.asked_generation == self.screen.ahead.generation;
        // One that a resize or a change overtook says nothing about the next.
        if !right && current {
            self.screen.ahead.failures += 1;
            if self.screen.ahead.failures >= MAX_FAILURES {
                self.screen.ahead.off = true;
            }
            self.perf(|| format!("ahead-failed rc={rc} ok={ok} rows={} json={json} wanted={at}", info.height));
            if self.debug {
                let size = format!("{}x{}", info.width, info.height);
                self.sys.stdio.print_err(&format!("tmdr: strip ahead failed: rc {rc}, {size}, {json}, wanted {at}"));
            }
        }
        if !right || !current || !self.screen.bands.valid || self.exit.is_some() {
            object.remove(plat, OwnedSlot::AheadSent);
            return;
        }
        self.screen.ahead.failures = 0;
        let id = self.screen.bands.new_image_id();
        let row = (self.screen.ahead.doc - y) as u32;
        let segs = run_segs(&[Run { row, h: rows }], y, self.screen.bands.top());
        self.screen.bands.add_image(id, rows, segs, hashes, masked);
        self.keep_pixels(id, &pixels);
        let mut out = String::new();
        let head = format!("a=t,f=32,s={w},v={rows},i={id},q=1");
        if shm {
            push_apc(&mut out, &format!("{head},t=s,S={len};{}", b64(object.name.as_bytes())), false);
            self.screen.ahead.sent = object;
        } else {
            object.remove(plat, OwnedSlot::AheadSent);
            let image = Pixels { rgba: &pixels, w, h: rows };
            let medium = self.screen.term.medium;
            self.screen.ahead.sent = self.screen.presenter.transmit(plat, image, &head, medium, &mut out);
            self.screen.ahead.sent.own(plat, OwnedSlot::AheadSent);
        }
        let mut cmds = Vec::new();
        let budget = self.cache_budget();
        self.screen.bands.evict(budget, &mut cmds);
        self.forget_pixels(&cmds);
        push_frees(&mut out, &cmds);
        self.screen.ahead.image = Some(id);
        self.screen.ahead.ack = Some(self.screen.presenter.ask_ack(&mut out));
        self.screen.ahead.ack_since = started;
        self.write_frame(&out);
        self.perf(|| {
            format!(
                "ahead snap={} total={} cpu={} px={len} out={} doc={} rows={rows} imgs={} mb={}",
                float(info.ms),
                float(web.now_ms() - started),
                float(plat.cpu_ms() - cpu0),
                out.len(),
                self.screen.ahead.doc,
                self.screen.bands.imgs.len(),
                self.screen.bands.bytes() / 1_000_000,
            )
        });
    }

    /// A graphics reply about a strip: true when it was one. The terminal refusing an image ends strips for this run.
    pub fn ahead_reply(&mut self, id: ImageId, ok: bool) -> bool {
        let plat = self.sys.plat;
        if self.screen.ahead.image == Some(id) && !ok {
            self.screen.ahead.off = true;
            self.screen.upload_errors += 1;
            self.reset_bands();
            self.screen.dirty = true;
            return true;
        }
        let ahead = &mut self.screen.ahead;
        if ahead.ack != Some(id) {
            return false;
        }
        ahead.ack = None;
        ahead.taken.remove(plat, OwnedSlot::AheadTaken);
        ahead.taken = std::mem::take(&mut ahead.sent);
        ahead.taken.own(plat, OwnedSlot::AheadTaken);
        ahead.sent.own(plat, OwnedSlot::AheadSent);
        true
    }
}
