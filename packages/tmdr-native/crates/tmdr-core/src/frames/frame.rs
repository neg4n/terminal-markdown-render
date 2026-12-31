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

use std::fmt;

use super::ahead::MARGIN_CSS;
use super::bands::{
    Cmd, FILM_BANDS, MAX_BANDS, Plan, Run, SETTLED_BANDS, clip_bands, compact_run, merge_runs, run_bands, run_segs,
    sort_bands,
};
use super::present::{BandFrame, FlatFrame, Pixels, Sprite, push_frees, row_hashes, split_hashes};
use crate::app::{App, Awaiting};
use crate::engine::json::{json_field_f64, json_field_str};
use crate::screen::{CssRows, HOLD_MAX_MS, TRAILING_MS};
use crate::sys::{Rect, ViewId, WebEvent};
use crate::term::ImageId;
use crate::term::session::Probe;
use crate::text::float;

/// Images no band shows stay in the terminal up to this many panes of bytes, for scrolling back.
/// It holds the pane, the rows taken ahead (Bands::window: two and a half panes) and the strips that run past them.
pub const CACHE_PANES: u64 = 4;

/// What a diff frame is for, as the logs name it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// The terminal may not have what the last frame sent.
    Whole,
    /// The trailing one.
    Settle,
    Diff,
    /// An animated image's next frame.
    Film,
    /// Only the rows that changed, whatever for.
    Part,
}

impl fmt::Display for Kind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Kind::Whole => "whole",
            Kind::Settle => "settle",
            Kind::Diff => "diff",
            Kind::Film => "film",
            Kind::Part => "part",
        })
    }
}

/// What a diff frame is asked to show, and the buffers it works in.
struct Diff<'a> {
    page: ViewId,
    now: f64,
    asked: Kind,
    resend: bool,
    /// The snapshot.
    rgba: &'a mut Vec<u8>,
    /// The rows that go up, one below the other.
    up: &'a mut Vec<u8>,
}

/// The snapshot does not do for a frame of a part of the pane.
struct NeedsWholePane;

fn same_place(a: Sprite, b: Sprite) -> bool {
    a.x0 == b.x0 && a.x1 == b.x1 && a.y0 == b.y0 && a.y1 == b.y1
}

/// Pane rows [row, end) and what it takes to begin and end them at whole CSS pixels, within a pane of `h` rows.
fn whole_css(run: Run, k: u32, h: u32) -> Run {
    let row = run.row - run.row % k;
    let end = (run.end().div_ceil(k) * k).min(h);
    Run { row, h: end - row }
}

/// Makes room for `len` bytes, keeping what is there.
fn reserve(buffer: &mut Vec<u8>, len: usize) {
    if buffer.len() < len {
        buffer.resize(len, 0);
    }
}

impl App<'_> {
    /// Device pixels per CSS pixel of the page view's snapshots when that is a whole number, else 0: strips and
    /// document rows need whole pixels.
    pub fn whole_scale(&self) -> u32 {
        let w = self.page_size.css_w;
        if w == 0 || !self.screen.px_w.is_multiple_of(w) {
            return 0;
        }
        self.screen.px_w / w
    }

    /// The pinned rows (the sticky header) in device pixels.
    pub fn pin_rows(&self, k: u32) -> u32 {
        if k == 0 || self.screen.pin_css <= 0.0 {
            return 0;
        }
        (self.screen.pin_css * f64::from(k)).ceil() as u32
    }

    /// Where the sprite goes, in device pixels of a `w` x `h` pane: what floats below the header, whole pixels outward.
    fn sprite_rect(&self, k: u32, w: u32, h: u32) -> Sprite {
        let float = self.screen.float_css;
        if k == 0 || float.w <= 0.0 || float.h <= 0.0 {
            return Sprite::default();
        }
        let k = f64::from(k);
        // A cast makes 0 of what is negative.
        let place = Sprite {
            id: None,
            x0: (float.x * k).floor() as u32,
            x1: (((float.x + float.w) * k).ceil() as u32).min(w),
            y0: (float.y * k).floor() as u32,
            y1: (((float.y + float.h) * k).ceil() as u32).min(h),
            hash: 0,
        };
        if place.shown() { place } else { Sprite::default() }
    }

    /// Forgets what the terminal shows: the next frame frees every image and is whole.
    pub fn reset_bands(&mut self) {
        let screen = &mut self.screen;
        screen.ahead.generation += 1;
        screen.bands.reset();
        screen.bands.orphans.extend(screen.sprite.id.take());
        screen.sprite.hash = 0;
    }

    /// The bytes that the images of an animated image may still grow by. Rows taken ahead leave them free, or every
    /// frame of it would push out a strip and every strip would be taken again.
    pub fn film_reserve(&self) -> u64 {
        let sy = self.screen.sy;
        let pane = CssRows { y0: sy, y1: sy + f64::from(self.page_size.css_h) };
        let rows = self.screen.film.rows.shared(pane);
        if rows.none() {
            return 0;
        }
        let device_rows = ((rows.y1 - rows.y0) * f64::from(self.whole_scale())).ceil() as u64;
        (FILM_BANDS as u64 - 1) * u64::from(self.screen.bands.w) * 4 * device_rows
    }

    pub fn cache_budget(&self) -> u64 {
        CACHE_PANES * u64::from(self.screen.bands.w) * u64::from(self.screen.bands.h) * 4
    }

    /// The pacer: a frame when the page changed or scrolled and the terminal took the last frame, and once more 100 ms
    /// after the last change.
    pub fn frame(&mut self, now: f64) {
        if self.screen.held && now - self.screen.held_since > HOLD_MAX_MS {
            if self.debug {
                let waited = float(HOLD_MAX_MS);
                self.sys.stdio.print_err(&format!("tmdr: no page.present for {waited} ms, showing the page"));
            }
            self.present_page();
        }
        let Some(page) = self.page else { return };
        if self.screen.held || self.screen.term.probe != Probe::Supported || self.exit.is_some() {
            return;
        }
        if self.screen.px_w == 0 || !self.screen.painted {
            return;
        }
        if self.screen.stand_in {
            self.screen.size_wait_since.get_or_insert(now);
        }
        if self.waits_for_size(now) {
            return;
        }
        if self.screen.presenter.busy(now) {
            return;
        }
        self.screen.film.rest(now);
        let late = self.screen.trailing && now - self.screen.last_dirt >= TRAILING_MS;
        let lost = std::mem::take(&mut self.screen.presenter.lost);
        // A lost frame goes once more, unless the page changed since and the next frame is a new one anyway. The trailing
        // snapshot of a page that did not change is that frame sent again.
        let resend = lost && !self.screen.dirty;
        let moved = self.screen.sy != self.screen.snap_sy || self.screen.sx != self.screen.snap_sx;
        // Nothing asks for a frame: an animated image may show its next one.
        if !self.screen.dirty && !late && !resend && !moved {
            if self.film_waits(now) && now >= self.screen.film.next {
                self.film_frame(page, now);
            }
            return;
        }
        if resend && self.debug {
            self.sys.stdio.print_err("tmdr: no ack for the last frame, sending it again");
        }
        // A snapshot taken TRAILING_MS after the last dirt is the trailing one, whatever else asked for it.
        if late {
            self.screen.trailing = false;
        }
        if self.screen.presenter.cells.is_some() || self.screen.flat {
            self.flat_frame(page, now, resend, late);
            return;
        }
        // The terminal may not have what the last frame sent: start again from one whole image.
        if lost {
            self.reset_bands();
        }
        // A scroll goes first as a scroll frame, also when the pointer's hover changed too or the settle is due: those
        // come in the next frames, the settle once the scrolling stops, and see only the rows that really changed. A page
        // that changed otherwise is a diff frame at once, so no frame shows its old rows moved.
        if moved && !lost && !self.screen.change && self.scroll_frame(page, now) {
            if late {
                self.screen.trailing = true;
                self.screen.last_dirt = now;
            }
            return;
        }
        let kind = if lost {
            Kind::Whole
        } else if late {
            Kind::Settle
        } else {
            Kind::Diff
        };
        let known_rows = !late && !lost && !self.screen.change && !moved && self.offset_known();
        let rows = if known_rows { self.part_run() } else { None };
        self.diff_frame(page, now, kind, resend, rows);
    }

    /// Whether an animated image plays on the screen and nothing else is going on: the page was left alone for as long
    /// as a settle takes, and the terminal takes what it is sent.
    pub fn film_waits(&self, now: f64) -> bool {
        let s = &self.screen;
        s.film.plays(now)
            && s.painted
            && !s.held
            && !s.dirty
            && !s.trailing
            && s.wheel_pending == 0
            && s.presenter.misses == 0
            && s.term.probe == Probe::Supported
    }

    /// A frame of the rows of the animated images, sent if they changed. Rows of the image that the terminal keeps for a
    /// scroll stay, as an older frame of it: the settle after the scroll puts them right.
    fn film_frame(&mut self, page: ViewId, now: f64) {
        self.screen.film.looked = Some(now);
        if self.screen.presenter.cells.is_some() || self.screen.flat {
            self.flat_frame(page, now, false, false);
        } else {
            let CssRows { y0, y1 } = self.screen.film.rows;
            let sy = self.screen.sy;
            self.screen.part_pane = CssRows { y0: y0 - sy, y1: y1 - sy };
            let rows = self.part_run();
            self.diff_frame(page, now, Kind::Film, false, rows);
        }
        if self.screen.presenter.ack.is_some() {
            self.screen.film.changed = now;
        } else {
            self.screen.film.rest(self.sys.web.now_ms());
        }
    }

    /// The pane rows that changed, when that is known and the frame can be made of them alone: whole CSS pixels, the
    /// sprite's rows all or none. No rows (h 0) when what changed is off the screen.
    fn part_run(&self) -> Option<Run> {
        let k = self.whole_scale();
        let screen = &self.screen;
        let b = &screen.bands;
        if k == 0 || !b.valid || !screen.aligned || b.w != screen.px_w || b.h != self.page_size.css_h * k {
            return None;
        }
        let sprite = self.sprite_rect(k, b.w, b.h);
        if self.pin_rows(k) != b.pin || !same_place(sprite, screen.sprite) {
            return None;
        }
        let doc = CssRows { y0: screen.part_doc.y0 - screen.sy, y1: screen.part_doc.y1 - screen.sy };
        let pane = CssRows { y0: 0.0, y1: f64::from(self.page_size.css_h) };
        let rows = doc.shared(pane).join(screen.part_pane.shared(pane));
        if rows.none() {
            return Some(Run { row: 0, h: 0 });
        }
        let mut r0 = rows.y0.floor() as u32 * k;
        let mut r1 = (rows.y1.ceil() as u32 * k).min(b.h);
        if sprite.shown() && r0 < sprite.y1 && sprite.y0 < r1 {
            let whole = whole_css(Run { row: sprite.y0, h: sprite.y1 - sprite.y0 }, k, b.h);
            r0 = r0.min(whole.row);
            r1 = r1.max(whole.end());
        }
        Some(Run { row: r0, h: r1 - r0 })
    }

    /// Cached rows of the document that changed off the screen are no longer the page's.
    fn forget_part(&mut self) {
        let k = f64::from(self.whole_scale());
        let screen = &mut self.screen;
        let part = std::mem::take(&mut screen.part_doc);
        screen.part_pane = CssRows::default();
        if part.none() {
            return;
        }
        let d0 = (part.y0 * k).floor() as i64;
        let d1 = (part.y1 * k).ceil() as i64;
        let top = screen.bands.y + i64::from(screen.bands.top());
        let end = screen.bands.y + i64::from(screen.bands.h);
        screen.bands.forget_docs(d0, d1.min(top));
        screen.bands.forget_docs(d0.max(end), d1);
    }

    /// Writes a frame's bytes; a terminal that is gone ends the run, and so does the signal that ended the wait for it.
    pub fn write_frame(&mut self, out: &str) {
        if self.screen.term.write(self.sys.plat, out) {
            return;
        }
        if let Some(signo) = self.sys.plat.write_ended_by() {
            self.signalled(signo);
        }
        self.exit.get_or_insert(0);
    }

    /// The root scroller moved and nothing else changed: the bands move, and a strip snapshot fills what no image holds.
    /// False when it cannot be done that way (no whole scale, an open popover, the header changed, no valid bands, a page
    /// that moved on), and a diff frame follows.
    fn scroll_frame(&mut self, page: ViewId, now: f64) -> bool {
        let mut up = std::mem::take(&mut self.screen.up);
        let done = self.scroll_frame_in(&mut up, page, now);
        self.screen.up = up;
        done
    }

    /// Whether the page was not what the runtime took it for when the last snapshot was made: something changed, or it is
    /// at another offset. WebKit does what it is asked in order, so when a snapshot is back, what the page said before it
    /// is in the queue, the answers to the wheel calls included. Rows of such a snapshot do not go next to older rows.
    fn page_moved_on(&mut self) -> bool {
        self.looked_at.extend(std::iter::from_fn(|| self.sys.web.next_event()));
        let mut sy = self.screen.sy;
        for event in &self.looked_at {
            match event {
                WebEvent::PageSaid { view, json }
                    if self.page == Some(*view) && json_field_str(json, "t") == "dirt" =>
                {
                    match json_field_str(json, "kind").as_str() {
                        "change" => return true,
                        // While wheel answers are due, the last of them says where the page is.
                        "scroll" if self.screen.wheel_pending == 0 => sy = json_field_f64(json, "sy", sy),
                        _ => {}
                    }
                }
                WebEvent::Evaluated { request, ok, json } if self.awaiting.get(request) == Some(&Awaiting::Wheel) => {
                    if !ok {
                        return true;
                    }
                    sy = json_field_f64(json, "sy", sy);
                }
                _ => {}
            }
        }
        sy != self.screen.sy
    }

    /// `scroll_frame`, its strips put together in `up`.
    fn scroll_frame_in(&mut self, up: &mut Vec<u8>, page: ViewId, now: f64) -> bool {
        let (web, plat) = (self.sys.web, self.sys.plat);
        let k = self.whole_scale();
        let screen = &self.screen;
        if k == 0 || !screen.bands.valid || !screen.aligned || screen.popover || screen.sx != screen.snap_sx {
            return false;
        }
        let y2 = screen.sy * f64::from(k);
        if y2 != y2.floor() {
            return false;
        }
        let pin = self.pin_rows(k);
        let w = screen.px_w;
        let h = self.page_size.css_h * k;
        if pin != screen.bands.pin || w != screen.bands.w || h != screen.bands.h {
            return false;
        }
        let sprite = screen.sprite;
        if !same_place(self.sprite_rect(k, w, h), sprite) {
            return false;
        }
        let started = web.now_ms();
        let cpu0 = plat.cpu_ms();
        let y2 = y2 as i64;
        let bands = &mut self.screen.bands;
        if y2 != bands.y {
            bands.down = y2 > bands.y;
        }
        let Plan { bands: mut first, runs: gaps } = bands.plan_scroll(y2);
        // Whole CSS pixels, so the strip's rows are the pane's rows; and when the bands have grown too many (thin ones,
        // from small scrolls), the thinnest neighbours come again in the same strip.
        let mut wanted: Vec<Run> = gaps.iter().map(|gap| whole_css(*gap, k, h)).collect();
        sort_bands(&mut first);
        if let Some(thin) = compact_run(&first, gaps.len(), pin, MAX_BANDS, MAX_BANDS / 2) {
            wanted.push(whole_css(thin, k, h));
        }
        let runs = merge_runs(wanted);
        let mut next = clip_bands(&first, &runs);
        let mut id = None;
        let total: u32 = runs.iter().map(|run| run.h).sum();
        let mut snap_ms = 0.0;
        let stride = w as usize * 4;
        let need = stride * total as usize;
        if !runs.is_empty() {
            self.flush_wheel();
            reserve(up, need);
            let mut at = 0;
            for run in &runs {
                let rect = Rect { x: 0, y: (run.row / k) as i32, w: self.page_size.css_w, h: run.h / k };
                let info = match web.snapshot(page, rect, w, &mut up[at..]) {
                    Ok(info) => info,
                    Err(failed) => {
                        if self.debug {
                            self.sys.stdio.print_err(&format!("tmdr: strip snapshot failed {failed}"));
                        }
                        return false;
                    }
                };
                snap_ms += info.ms;
                if info.width != w || info.height != run.h {
                    return false;
                }
                at += run.h as usize * stride;
            }
            if self.page_moved_on() {
                return false;
            }
            let bands = &mut self.screen.bands;
            let image = bands.new_image_id();
            let (hashes, masked) = split_hashes(plat, &up[..need], w, total, sprite.x0, sprite.x1);
            bands.add_image(image, total, run_segs(&runs, y2, bands.top()), hashes, masked);
            self.keep_pixels(image, &up[..need]);
            next.extend(run_bands(image, &runs));
            id = Some(image);
        }
        if next.len() > MAX_BANDS {
            self.screen.bands.valid = false;
            if id.is_some() {
                self.screen.bands.imgs.pop();
            }
            return false;
        }
        let budget = self.cache_budget();
        let cmds = self.screen.bands.commit(next, y2, budget);
        self.forget_pixels(&cmds);
        let mut out = String::new();
        let (cell_w, cell_h) = self.screen.term.cell();
        let frame = BandFrame {
            id,
            image: Pixels { rgba: &up[..need], w, h: total },
            cmds: &cmds,
            sprite,
            sprite_new: false,
            sprite_rgba: &[],
            sprite_free: None,
            cell_w,
            cell_h,
            medium: self.screen.term.medium,
            resend: false,
        };
        let places = self.screen.presenter.band_frame(plat, frame, now, &mut out);
        self.write_frame(&out);
        self.screen.snap_sx = self.screen.sx;
        self.screen.snap_sy = self.screen.sy;
        if self.screen.debug_frames {
            // What the terminal shows now, composed from the kept copies, for scripts/rex-check.mjs.
            let (screen, _) = self.compose_bands();
            self.debug_frame(&screen, w, h);
        }
        self.perf(|| {
            format!(
                "frame kind=scroll snap={} diff=0 total={} cpu={} px={need} out={} places={places} uploads={} bands={} imgs={} sy={}",
                float(snap_ms),
                float(web.now_ms() - started),
                float(plat.cpu_ms() - cpu0),
                out.len(),
                u32::from(id.is_some()),
                self.screen.bands.bands.len(),
                self.screen.bands.imgs.len(),
                float(self.screen.sy),
            )
        });
        true
    }

    /// TMDR_DEBUG_FRAMES: a frame's pixels in a temp file, named on stderr.
    fn debug_frame(&self, rgba: &[u8], w: u32, h: u32) {
        if let Ok(path) = self.sys.plat.temp_put(rgba) {
            self.sys.stdio.print_err(&format!("tmdr frame file {w}x{h} {path}"));
        }
    }

    /// What of a snapshot goes up.
    fn plan_rows(&self, asked: Kind, part: Option<Run>, hashes: &[u64], masked: &[u64]) -> Plan {
        match part {
            Some(film) if asked == Kind::Film => self.screen.bands.plan_film(hashes, masked, film),
            _ => self.screen.bands.plan_diff(hashes, masked),
        }
    }

    /// A snapshot, compared row by row with what the terminal shows: the rows that changed go up as one image. `part`:
    /// only of those pane rows, the rest being as the terminal shows it.
    fn diff_frame(&mut self, page: ViewId, now: f64, asked: Kind, resend: bool, part: Option<Run>) {
        if part.is_some_and(|rows| rows.h == 0) {
            self.forget_part();
            self.screen.dirty = false;
            return;
        }
        let mut rgba = std::mem::take(&mut self.screen.presenter.rgba);
        let mut up = std::mem::take(&mut self.screen.up);
        let mut diff = Diff { page, now, asked, resend, rgba: &mut rgba, up: &mut up };
        if let Err(NeedsWholePane) = self.diff_frame_in(&mut diff, part) {
            // Without a part this cannot fail again.
            let _ = self.diff_frame_in(&mut diff, None);
        }
        self.screen.presenter.rgba = rgba;
        self.screen.up = up;
    }

    /// `diff_frame` in its buffers. Fails only for a part.
    fn diff_frame_in(&mut self, diff: &mut Diff<'_>, part: Option<Run>) -> Result<(), NeedsWholePane> {
        let (web, plat) = (self.sys.web, self.sys.plat);
        let Diff { page, now, asked, resend, .. } = *diff;
        let k = self.whole_scale();
        let kind = if part.is_some() { Kind::Part } else { asked };
        let px_w = self.screen.px_w;
        reserve(diff.rgba, self.snapshot_room());
        let started = web.now_ms();
        let cpu0 = plat.cpu_ms();
        self.flush_wheel();
        let sx = self.screen.sx;
        let sy = self.screen.sy;
        // The rows of the buffer: pane rows [first, first + info.height), those that count and a margin around them.
        let mut rect = Rect::WHOLE;
        let mut first = 0;
        if let Some(rows) = part {
            let margin = MARGIN_CSS * k;
            first = rows.row.saturating_sub(margin);
            let end = (rows.end() + margin).min(self.screen.bands.h);
            rect = Rect { x: 0, y: (first / k) as i32, w: self.page_size.css_w, h: (end - first) / k };
        }
        let info = match web.snapshot(page, rect, px_w, diff.rgba) {
            Ok(info) => info,
            Err(failed) => {
                if self.debug {
                    self.sys.stdio.print_err(&format!("tmdr: snapshot failed {failed}"));
                }
                return Ok(());
            }
        };
        let moved_on = self.page_moved_on();
        if moved_on && part.is_some() {
            return Err(NeedsWholePane);
        }
        let known = self.offset_known() && !moved_on;
        let diff0 = web.now_ms();
        let w = info.width;
        let h = if part.is_some() { self.screen.bands.h } else { info.height };
        let stride = w as usize * 4;
        let rgba: &[u8] = &diff.rgba[..stride * info.height as usize];
        if part.is_some_and(|rows| w != self.screen.bands.w || first + info.height < rows.end()) {
            return Err(NeedsWholePane);
        }
        // A new size, header or floating box makes every image's rows mean something else: start again.
        let pin = self.pin_rows(k);
        let place = self.sprite_rect(k, w, h);
        let bands = &self.screen.bands;
        if bands.w != w || bands.h != h || pin != bands.pin || !same_place(place, self.screen.sprite) {
            self.reset_bands();
            let bands = &mut self.screen.bands;
            bands.w = w;
            bands.h = h;
            bands.pin = pin;
            bands.mask_top = place.y0;
            bands.over = place.y1;
            self.screen.sprite = place;
        }
        if self.screen.change {
            self.screen.bands.invalidate();
        }
        self.forget_part();
        let (mut hashes, mut masked) = split_hashes(plat, rgba, w, info.height, place.x0, place.x1);
        if let Some(rows) = part {
            // The rows outside are what the terminal shows.
            let taken = (rows.row - first) as usize..(rows.end() - first) as usize;
            let shown = rows.row as usize..rows.end() as usize;
            let with_front = |of_part: &[u64]| {
                let mut all = self.screen.bands.front.clone();
                all[shown.clone()].copy_from_slice(&of_part[taken.clone()]);
                all
            };
            (hashes, masked) = (with_front(&hashes), with_front(&masked));
            let plan = self.plan_rows(asked, part, &hashes, &masked);
            if plan.bands.len() + plan.runs.len() > MAX_BANDS {
                // No room for more bands, and no snapshot of the rest: the whole pane then.
                return Err(NeedsWholePane);
            }
        }
        let has_sprite = place.shown() && part.is_none_or(|rows| rows.row <= place.y0 && place.y1 <= rows.end());
        let mut sprite_free = None;
        let mut sprite_new = false;
        if has_sprite {
            let hash = self.cut_sprite(&rgba[(place.y0 - first) as usize * stride..], stride);
            let sprite = &mut self.screen.sprite;
            if hash != sprite.hash || sprite.id.is_none() || resend {
                sprite_free = sprite.id.replace(self.screen.bands.new_image_id());
                sprite.hash = hash;
                sprite_new = true;
            }
        }
        if self.screen.verify && self.screen.bands.valid && part.is_none() && known {
            self.verify_bands(&format!("before-{kind}"), &hashes);
        }
        let Plan { bands: mut kept, mut runs } = self.plan_rows(asked, part, &hashes, &masked);
        self.screen.snap_sx = sx;
        self.screen.snap_sy = sy;
        self.screen.dirty = false;
        let changed = std::mem::take(&mut self.screen.change);
        // The offset in device pixels, when it is known and whole.
        let y = Some(sy * f64::from(k)).filter(|y| known && k > 0 && *y == y.floor()).map(|y| y as i64);
        let aligned = y.is_some();
        let y = y.unwrap_or(0);
        let budget = self.cache_budget();
        if runs.is_empty() && !resend && !sprite_new {
            if changed {
                // Images the page change made stale go now, though no pane row changed. The rows are those of the
                // snapshot's offset: the bands may hold one that a scroll expected and the page did not take.
                self.screen.aligned = aligned;
                let cmds = self.screen.bands.stay(y, budget);
                self.forget_pixels(&cmds);
                let mut out = String::new();
                push_frees(&mut out, &cmds);
                if !out.is_empty() {
                    self.write_frame(&out);
                }
            }
            if self.screen.aligned {
                self.screen.bands.keep_shown();
            }
            self.perf(|| {
                format!(
                    "frame kind=same of={kind} snap={} diff={} total={} cpu={} px=0 out=0 places=0 uploads=0",
                    float(info.ms),
                    float(web.now_ms() - diff0),
                    float(web.now_ms() - started),
                    float(plat.cpu_ms() - cpu0),
                )
            });
            return Ok(());
        }
        let bands = &mut self.screen.bands;
        // Rows that changed with no change said (an image painted after its strip was taken) are stale in the cache too.
        if aligned && bands.valid && bands.y == y {
            let top = bands.top();
            for run in runs.iter().filter(|run| run.end() > top) {
                bands.forget_docs(y + i64::from(run.row.max(top)), y + i64::from(run.end()));
            }
        }
        // At the settle the thinnest neighbours come again as one, so the changes that follow find room for their bands.
        if kind == Kind::Settle
            && !resend
            && let Some(thin) = compact_run(&kept, runs.len(), pin, SETTLED_BANDS, SETTLED_BANDS / 2)
        {
            runs.push(thin);
            runs = merge_runs(runs);
            kept = bands.clip_out(&runs);
        }
        if resend || kept.len() + runs.len() > MAX_BANDS {
            kept = Vec::new();
            runs = vec![Run { row: 0, h }];
        }
        let whole = runs == [Run { row: 0, h }];
        let total: u32 = runs.iter().map(|run| run.h).sum();
        let up_len = stride * total as usize;
        let id = if runs.is_empty() { None } else { Some(bands.new_image_id()) };
        let pixels = if whole {
            rgba
        } else {
            reserve(diff.up, up_len);
            let mut left = &mut diff.up[..up_len];
            for run in &runs {
                let from = (run.row - first) as usize * stride;
                let (rows, rest) = left.split_at_mut(run.h as usize * stride);
                rows.copy_from_slice(&rgba[from..from + rows.len()]);
                left = rest;
            }
            &diff.up[..up_len]
        };
        if let Some(id) = id {
            let of_runs = |all: &[u64]| {
                let mut hashes = Vec::with_capacity(total as usize);
                for run in &runs {
                    hashes.extend_from_slice(&all[run.row as usize..run.end() as usize]);
                }
                hashes
            };
            bands.add_image(id, total, run_segs(&runs, y, bands.top()), of_runs(&hashes), of_runs(&masked));
            // Rows taken at a fraction of a device pixel, or at an offset not known yet, are no document rows anywhere
            // else.
            if !aligned && let Some(img) = bands.imgs.last_mut() {
                img.cacheable = false;
            }
        }
        self.screen.aligned = aligned;
        let mut next = kept;
        if let Some(id) = id {
            self.keep_pixels(id, pixels);
            next.extend(run_bands(id, &runs));
        }
        let cmds = self.screen.bands.commit(next, y, budget);
        self.forget_pixels(&cmds);
        if aligned {
            self.screen.bands.keep_shown();
        }
        let diff_ms = web.now_ms() - diff0;
        let mut out = String::new();
        let (cell_w, cell_h) = self.screen.term.cell();
        let frame = BandFrame {
            id,
            image: Pixels { rgba: pixels, w, h: total },
            cmds: &cmds,
            sprite: self.screen.sprite,
            sprite_new,
            sprite_rgba: &self.screen.sprite_px,
            sprite_free,
            cell_w,
            cell_h,
            medium: self.screen.term.medium,
            resend,
        };
        let places = self.screen.presenter.band_frame(plat, frame, now, &mut out);
        self.write_frame(&out);
        if self.screen.debug_frames {
            if part.is_none() {
                self.debug_frame(rgba, w, h);
            } else {
                let (screen, _) = self.compose_bands();
                self.debug_frame(&screen, w, h);
            }
        }
        if self.screen.verify && part.is_none() {
            self.verify_bands(&format!("after-{kind}"), &hashes);
        }
        self.screen.presenter.last_ms = web.now_ms() - started;
        self.perf(|| {
            format!(
                "frame kind={kind} snap={} diff={} total={} cpu={} px={up_len} out={} places={places} uploads=1 bands={} imgs={} sy={}",
                float(info.ms),
                float(diff_ms),
                float(self.screen.presenter.last_ms),
                float(plat.cpu_ms() - cpu0),
                out.len(),
                self.screen.bands.bands.len(),
                self.screen.bands.imgs.len(),
                float(sy),
            )
        });
        if self.debug {
            self.sys.stdio.print_err(&format!(
                "tmdr frame {} ({kind}): {w}x{h}, {total} rows up, snapshot {} ms, {} bytes",
                self.screen.presenter.frames,
                float(info.ms),
                out.len(),
            ));
        }
        Ok(())
    }

    /// The bytes that a snapshot of the whole view may need: a few rows more than its size says.
    fn snapshot_room(&self) -> usize {
        let px_w = self.screen.px_w;
        let rows = f64::from(self.page_size.css_h) * f64::from(px_w) / f64::from(self.page_size.css_w);
        px_w as usize * (rows.ceil() as usize + 4) * 4
    }

    /// The sprite: what floats, cut from a snapshot whose rows from the sprite's first on are `rows`. Answers the hash
    /// of its pixels, so that it is uploaded again when they changed.
    fn cut_sprite(&mut self, rows: &[u8], stride: usize) -> u64 {
        let place = self.screen.sprite;
        let w = place.x1 - place.x0;
        let h = place.y1 - place.y0;
        let left = place.x0 as usize * 4;
        let row_len = w as usize * 4;
        let len = row_len * h as usize;
        reserve(&mut self.screen.sprite_px, len);
        let sprite_px = &mut self.screen.sprite_px[..len];
        for (to, from) in sprite_px.chunks_exact_mut(row_len).zip(rows.chunks(stride)) {
            to.copy_from_slice(&from[left..left + row_len]);
        }
        let hash = |hash: u64, row: u64| (hash ^ row).wrapping_mul(1_099_511_628_211);
        row_hashes(self.sys.plat, sprite_px, w, h).into_iter().fold(1_469_598_103_934_665_603, hash)
    }

    /// Every frame one whole image: inside tmux, where placeholders show one image per pane, and with TMDR_FLAT=1.
    fn flat_frame(&mut self, page: ViewId, now: f64, resend: bool, late: bool) {
        let (web, plat) = (self.sys.web, self.sys.plat);
        self.screen.dirty = false;
        self.screen.change = false;
        self.screen.part_doc = CssRows::default();
        self.screen.part_pane = CssRows::default();
        let room = self.snapshot_room();
        reserve(&mut self.screen.presenter.rgba, room);
        let started = web.now_ms();
        let cpu0 = plat.cpu_ms();
        self.flush_wheel();
        self.screen.snap_sx = self.screen.sx;
        self.screen.snap_sy = self.screen.sy;
        let info = match web.snapshot(page, Rect::WHOLE, self.screen.px_w, &mut self.screen.presenter.rgba) {
            Ok(info) => info,
            Err(failed) => {
                if self.debug {
                    self.sys.stdio.print_err(&format!("tmdr: snapshot failed {failed}"));
                }
                return;
            }
        };
        let (w, h) = (info.width, info.height);
        let len = w as usize * h as usize * 4;
        let presenter = &mut self.screen.presenter;
        let hashes = row_hashes(plat, &presenter.rgba[..len], w, h);
        // A frame equal to the one on screen is not sent: the trailing snapshot of a page that did not change, or one
        // that a change no pixel shows asked for.
        if !resend && w == presenter.front_w && hashes == presenter.front {
            let of = if late { "trailing" } else { "full" };
            self.perf(|| {
                format!(
                    "frame kind=same of={of} snap={} diff=0 total={} cpu={} px=0 out=0 places=0 uploads=0",
                    float(info.ms),
                    float(web.now_ms() - started),
                    float(plat.cpu_ms() - cpu0),
                )
            });
            return;
        }
        presenter.front = hashes;
        presenter.front_w = w;
        let mut out = String::new();
        let term = &self.screen.term;
        let frame = FlatFrame { w, h, cols: term.size.cols, rows: term.size.rows, medium: term.medium, resend };
        presenter.frame(plat, frame, now, &mut out);
        self.write_frame(&out);
        let last_ms = web.now_ms() - started;
        self.screen.presenter.last_ms = last_ms;
        let kind = match (resend, late) {
            (true, _) => "resend",
            (false, true) => "trailing",
            (false, false) => "full",
        };
        self.perf(|| {
            format!(
                "frame kind={kind} snap={} diff=0 total={} cpu={} px={len} out={} places=0 uploads=1",
                float(info.ms),
                float(last_ms),
                float(plat.cpu_ms() - cpu0),
                out.len(),
            )
        });
        if self.screen.debug_frames {
            self.debug_frame(&self.screen.presenter.rgba[..len], w, h);
        }
        if self.debug {
            self.sys.stdio.print_err(&format!(
                "tmdr frame {}: {w}x{h} snapshot {} ms, {} bytes, {} ms",
                self.screen.presenter.frames,
                float(info.ms),
                out.len(),
                float(last_ms),
            ));
        }
    }

    /// TMDR_VERIFY_BANDS and TMDR_DEBUG_FRAMES: a copy of each image's pixels.
    pub fn keep_pixels(&mut self, id: ImageId, pixels: &[u8]) {
        if self.screen.verify || self.screen.debug_frames {
            self.screen.pixels.insert(id, pixels.to_vec());
        }
    }

    pub fn forget_pixels(&mut self, cmds: &[Cmd]) {
        for cmd in cmds {
            if let Cmd::Free { img } = cmd {
                self.screen.pixels.remove(img);
            }
        }
    }

    /// The screen the bands and the sprite make, from the kept copies, and how many rows no copy had.
    fn compose_bands(&self) -> (Vec<u8>, u64) {
        let bands = &self.screen.bands;
        let stride = bands.w as usize * 4;
        let mut screen = vec![0; stride * bands.h as usize];
        let mut missing = 0;
        for band in &bands.bands {
            let Some(pixels) = self.screen.pixels.get(&band.img) else {
                missing += u64::from(band.h);
                continue;
            };
            let (to, from, len) = (band.dst as usize * stride, band.src as usize * stride, band.h as usize * stride);
            screen[to..to + len].copy_from_slice(&pixels[from..from + len]);
        }
        let sprite = self.screen.sprite;
        if sprite.shown() && sprite.id.is_some() {
            let left = sprite.x0 as usize * 4;
            let row_len = (sprite.x1 - sprite.x0) as usize * 4;
            let rows = screen[sprite.y0 as usize * stride..sprite.y1 as usize * stride].chunks_exact_mut(stride);
            for (to, from) in rows.zip(self.screen.sprite_px.chunks_exact(row_len)) {
                to[left..left + row_len].copy_from_slice(from);
            }
        }
        (screen, missing)
    }

    /// Composes the bands from the kept copies and compares the result with the snapshot's row hashes, and the model's
    /// front hashes with both: `rows` pane rows the terminal shows differently from the page, `model` rows where the
    /// model's idea of the screen is not what the bands compose.
    fn verify_bands(&self, when: &str, hashes: &[u64]) {
        let bands = &self.screen.bands;
        let (screen, missing) = self.compose_bands();
        let sprite = self.screen.sprite;
        let (composed, masked) = split_hashes(self.sys.plat, &screen, bands.w, bands.h, sprite.x0, sprite.x1);
        let mut rows = 0;
        let mut model = 0;
        let mut first = -1;
        for r in 0..bands.h {
            let at = r as usize;
            if hashes.get(at) != Some(&composed[at]) {
                rows += 1;
                if first < 0 {
                    first = i64::from(r);
                }
            }
            if bands.front.get(at) != Some(&bands.row_hash(&composed, &masked, r)) {
                model += 1;
            }
        }
        let line = format!(
            "verify {when} rows={rows} first={first} model={model} missing={missing} bands={} sy={}",
            bands.bands.len(),
            float(self.screen.sy),
        );
        if self.screen.perf.is_some() {
            self.perf(|| line);
        } else {
            self.sys.stdio.print_err(&format!("tmdr {line}"));
        }
    }
}
