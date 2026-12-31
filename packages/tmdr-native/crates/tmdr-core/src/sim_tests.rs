//! The whole runtime between a page and a terminal made of plain data, on a clock that only moves when the runtime
//! sleeps or waits for the page. No WebKit and no tty: what a run does depends on its steps alone.
//!
//! The page is a column of rows, each with an ink of its own, and it does what it is asked in order, each thing taking
//! as long as the test says. The terminal reads the bytes the runtime writes, keeps the images and placements they
//! name, and looks at the screen at the end of every frame. The tests judge that screen, not the runtime's model.

use std::cell::{RefCell, RefMut};
use std::collections::{HashMap, VecDeque};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use proptest::prelude::*;
use proptest::test_runner::RngSeed;

use crate::app::{App, Mode, TTY_TOKEN};
use crate::screen::SIZE_WAIT_MS;
use crate::sys::{
    Asset, Assets, CallId, Env, Errno, Eval, Fd, FileStat, FrameInfo, KeyInput, NavId, Output, OwnedSlot, Peek,
    PeekFailed, PeekShot, Plat, PointerInput, PointerKind, Process, Rect, RequestId, Role, SnapshotFailed, Stdio, Sys,
    TaskId, Token, ViewId, ViewSize, Web, WebEvent, WebStartFailed, Winsize, World,
};
use crate::term::Rgb;

const PANE_W: u32 = 4;
const PANE_H: u32 = 160;
const CELL_H: u32 = 16;
const OWN_SIZE: Winsize = Winsize { cols: 2, rows: PANE_H / CELL_H, px_w: PANE_W, px_h: PANE_H };
/// What Rex gives a pane that no window has taken yet.
const STAND_IN: Winsize = Winsize { cols: 80, rows: 24, px_w: 640, px_h: 384 };
/// The page's length, and what an edit can cut it to.
const LONG: i64 = 2000;
const SHORT: i64 = 400;
/// The rows that change together when the pointer is over one of them.
const BLOCK: i64 = 20;
/// A box that scrolls by itself, at document rows [BOX, BOX + BOX_H), and how far it goes.
const BOX: i64 = 300;
const BOX_H: i64 = 60;
const BOX_MAX: i64 = 200;
/// An animated image at document rows [FILM, FILM + FILM_H): four frames of FILM_MS each, over and over or once.
const FILM: i64 = 100;
const FILM_H: i64 = 40;
const FILM_MS: f64 = 100.0;
/// The most images one cell may draw. Every placement in a cell doubles those already there (`Sim::fill_cells`).
const CELL_IMAGES: u64 = 15;
/// The page says what changed this long after it did, with its next paint.
const PAINT_MS: f64 = 12.0;
const TTY: Fd = Fd(7);
const PAGE: ViewId = ViewId(1);

#[derive(Clone, Debug)]
enum Ask {
    Eval {
        request: RequestId,
        script: String,
    },
    Hover {
        at: i64,
    },
    Peek {
        request: RequestId,
        y: i64,
        row: i64,
        rows: u32,
        shm: String,
    },
    /// Every row looks different, and the page may get another length.
    Edit {
        rows: i64,
    },
    /// Takes its turn and does nothing: a snapshot, which reads the page when its turn comes.
    Nothing,
}

/// What a paint will say changed: rows of the document, or any of them.
#[derive(Clone, Copy, Debug)]
enum Painted {
    Rows { y0: i64, y1: i64 },
    Everything,
}

/// What the page has at the film's rows: nothing special, an image that plays without end, or one that stops.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Clip {
    None,
    Endless,
    Once,
}

/// Something that is there from `at` on.
#[derive(Debug)]
struct At<T> {
    at: f64,
    what: T,
}

#[derive(Clone, Copy, Debug)]
struct Placed {
    img: u32,
    place: u32,
    row: u32,
    src: u32,
    h: u32,
}

#[derive(Debug)]
struct Sim {
    now: f64,
    /// The runtime sleeps no longer than this, so that the test can act.
    until: f64,

    // ---- the page: its queue, how long each thing asked takes (over and over), and its state
    asked: VecDeque<At<Ask>>,
    costs: Vec<f64>,
    asks: usize,
    /// The scripts asked for.
    scripts: Vec<String>,
    free_at: f64,
    y: i64,
    edits: u32,
    /// The block under the pointer.
    hover: Option<i64>,
    rows: i64,
    /// The box's own offset.
    inner: i64,
    film: Clip,
    paints: VecDeque<At<Painted>>,
    said: Vec<At<WebEvent>>,
    strips: HashMap<RequestId, Vec<u8>>,

    // ---- the terminal
    ack_ms: f64,
    typed: Vec<At<String>>,
    /// The runtime was told that something was typed. It is told once before it sleeps again, as by the shims.
    told_typed: bool,
    shared: HashMap<String, Vec<u8>>,
    images: HashMap<u32, Vec<u8>>,
    placed: Vec<Placed>,
    /// How often each cell row draws each placement, in a terminal that keeps them cell by cell, as WezTerm does.
    cells: Vec<HashMap<(u32, u32), u64>>,
    cursor: u32,
    frames: usize,
    /// The size the terminal says it has, and its background colour, if it tells.
    size: Winsize,
    background: Option<&'static str>,
    /// The page did not scroll as the runtime had to expect, and no frame has shown that yet.
    surprise: bool,
    /// The last frame's rows did not belong together.
    torn: bool,
    /// What was wrong with the screen at the end of a frame.
    wrong: Vec<String>,
}

// ---- the page

fn in_film(row: i64) -> bool {
    (FILM..FILM + FILM_H).contains(&row)
}

fn in_box(row: i64) -> bool {
    (BOX..BOX + BOX_H).contains(&row)
}

/// The document row an ink belongs to; -1 for no ink.
fn row_of(ink: u32) -> i64 {
    i64::from(ink & 0xFFFF) - 1
}

/// Where an ink keeps the film's frame.
const FILM_BITS: u32 = 3 << 22;

/// The film's frame an ink shows.
fn film_of(ink: u32) -> u32 {
    (ink & FILM_BITS) >> 22
}

fn put_inks(rgba: &mut [u8], inks: &[u32]) {
    let pixels = rgba.as_chunks_mut().0;
    let rows = pixels.as_chunks_mut::<{ PANE_W as usize }>().0;
    for (row, ink) in rows.iter_mut().zip(inks) {
        row.fill(ink.to_le_bytes());
    }
}

fn ink_at(rgba: &[u8], row: u32) -> u32 {
    let at = row as usize * PANE_W as usize * 4;
    rgba.get(at..at + 4).map_or(0, |pixel| u32::from_le_bytes(pixel.try_into().expect("four bytes")))
}

/// One hash for each row, without the columns [x0, x1).
fn hash_rows(rgba: &[u8], w: u32, x0: u32, x1: u32, out: &mut [u64]) {
    for (hash, row) in out.iter_mut().zip(rgba.chunks_exact(w as usize * 4)) {
        *hash = 1469598103934665603;
        for (pixel, x) in row.as_chunks::<4>().0.iter().zip(0..) {
            if (x0..x1).contains(&x) {
                continue;
            }
            for byte in pixel {
                *hash = (*hash ^ u64::from(*byte)).wrapping_mul(1099511628211);
            }
        }
    }
}

/// The numbers a script passes to `call`, which ends in its opening bracket.
fn call_args(script: &str, call: &str) -> Vec<f64> {
    let Some((_, rest)) = script.split_once(call) else { return Vec::new() };
    let args = rest.split(')').next().unwrap_or(rest);
    args.split(',').map(|arg| arg.trim().parse().unwrap_or(0.0)).collect()
}

impl Sim {
    fn new(film: Clip, costs: &[f64], ack_ms: f64) -> Sim {
        Sim {
            now: 1000.0,
            until: 0.0,
            asked: VecDeque::new(),
            costs: costs.to_vec(),
            asks: 0,
            scripts: Vec::new(),
            free_at: 0.0,
            y: 0,
            edits: 0,
            hover: None,
            rows: LONG,
            inner: 0,
            film,
            paints: VecDeque::new(),
            said: Vec::new(),
            strips: HashMap::new(),
            ack_ms,
            typed: Vec::new(),
            told_typed: false,
            shared: HashMap::new(),
            images: HashMap::new(),
            placed: Vec::new(),
            cells: vec![HashMap::new(); (PANE_H / CELL_H) as usize],
            cursor: 0,
            frames: 0,
            size: OWN_SIZE,
            background: None,
            surprise: false,
            torn: false,
            wrong: Vec::new(),
        }
    }

    /// The film's frame at this time.
    fn film_frame(&self) -> u32 {
        let n = (self.now / FILM_MS) as u32;
        match self.film {
            Clip::None => 0,
            Clip::Endless => n % 4,
            // It started when the page did.
            Clip::Once => (n - 10).min(3),
        }
    }

    /// What document row `row` looks like: its number, the edits so far, the film's frame, whether the pointer is over
    /// its block and, in the box, how far that has scrolled.
    fn ink(&self, row: i64) -> u32 {
        let over = u32::from(self.hover == Some(row / BLOCK));
        let inner = if in_box(row) { (self.inner / 8) as u32 } else { 0 };
        let film = if in_film(row) { self.film_frame() } else { 0 };
        (row + 1) as u32 | (self.edits % 64) << 16 | film << 22 | over << 24 | inner << 25
    }

    fn inks(&self, from: i64, rows: u32) -> Vec<u32> {
        (from..from + i64::from(rows)).map(|row| self.ink(row)).collect()
    }

    fn max_y(&self) -> i64 {
        self.rows - i64::from(PANE_H)
    }

    /// The fields every message about the page's layout has.
    fn layout(&self) -> String {
        let seen = self.film != Clip::None && FILM + FILM_H > self.y && FILM < self.y + i64::from(PANE_H);
        let film = if seen {
            format!(r#""ay0":{FILM},"ay1":{},"every":{FILM_MS:?},"loop":{:?}"#, FILM + FILM_H, FILM_MS * 4.0)
        } else {
            r#""ay0":0,"ay1":0,"every":0,"loop":0"#.to_owned()
        };
        let (y, max) = (self.y, self.max_y());
        format!(r#"{film},"sx":0,"sy":{y},"pin":0,"fx":0,"fy":0,"fw":0,"fh":0,"max":{max},"pop":false"#)
    }

    /// What changed at `at` is said with the next paint.
    fn paint(&mut self, at: f64, what: Painted) {
        self.paints.push_back(At { at: at + PAINT_MS, what });
    }

    fn do_paint(&mut self, paint: At<Painted>) {
        let (kind, y0, y1) = match paint.what {
            Painted::Rows { y0, y1 } => ("rows", y0 - self.y, y1 - self.y),
            Painted::Everything => ("change", 0, 0),
        };
        let json = format!(r#"{{"t":"dirt","kind":"{kind}","y0":{y0},"y1":{y1},{}}}"#, self.layout());
        self.said.push(At { at: paint.at, what: WebEvent::PageSaid { view: PAGE, json } });
    }

    /// Queues `what` behind everything asked before it.
    fn ask(&mut self, what: Ask) {
        let cost = self.costs[self.asks % self.costs.len()];
        self.asks += 1;
        self.free_at = self.free_at.max(self.now) + cost;
        self.asked.push_back(At { at: self.free_at, what });
    }

    /// The inks of `rows` pane rows from `from` on, once the page has done all it was asked before.
    fn snapshot(&mut self, from: i64, rows: u32) -> Vec<u32> {
        self.ask(Ask::Nothing);
        self.advance(self.free_at);
        self.inks(self.y + from, rows)
    }

    /// Moves the clock to `t`, the page doing what falls due until then.
    fn advance(&mut self, t: f64) {
        loop {
            let ask = self.asked.front().map_or(f64::INFINITY, |next| next.at);
            let paint = self.paints.front().map_or(f64::INFINITY, |next| next.at);
            if ask.min(paint) > t {
                break;
            }
            self.now = self.now.max(ask.min(paint));
            if paint < ask {
                if let Some(next) = self.paints.pop_front() {
                    self.do_paint(next);
                }
            } else if let Some(next) = self.asked.pop_front() {
                self.do_ask(next);
            }
        }
        self.now = self.now.max(t);
    }

    fn do_ask(&mut self, asked: At<Ask>) {
        let at = asked.at;
        match asked.what {
            Ask::Nothing => {}
            Ask::Edit { rows } => {
                self.edits += 1;
                if self.rows != rows {
                    self.surprise = true;
                }
                self.rows = rows;
                self.y = self.y.min(self.max_y());
                self.paint(at, Painted::Everything);
            }
            Ask::Hover { at: row } => {
                let block = (self.y + row) / BLOCK;
                if self.hover == Some(block) {
                    return;
                }
                let left = self.hover.replace(block).unwrap_or(block);
                self.paint(at, Painted::Rows { y0: block.min(left) * BLOCK, y1: (block.max(left) + 1) * BLOCK });
            }
            Ask::Eval { request, script } => {
                let json = self.answer(&script);
                self.said.push(At { at, what: WebEvent::Evaluated { request, ok: true, json } });
            }
            Ask::Peek { request, y, row, rows, shm } => {
                let mut rgba = vec![0; rows as usize * PANE_W as usize * 4];
                put_inks(&mut rgba, &self.inks(y + row, rows));
                self.shared.insert(shm, rgba.clone());
                self.strips.insert(request, rgba);
                let json = format!("[{y},{y}]");
                self.said.push(At { at, what: WebEvent::Peeked { request, ok: true, shm: true, json } });
            }
        }
    }

    /// What a script answers.
    fn answer(&mut self, script: &str) -> String {
        if let [_, y, _, dy] = call_args(script, "pageNative.wheel(")[..] {
            let (y, dy) = (self.y + y as i64, dy as i64);
            let inner = (self.inner + dy).clamp(0, BOX_MAX);
            if in_box(y) && inner != self.inner {
                self.inner = inner;
                self.surprise = true;
                let (y0, y1) = (BOX - self.y, BOX + BOX_H - self.y);
                return format!(r#"{{{},"scroll":false,"y0":{y0},"y1":{y1}}}"#, self.layout());
            }
            self.y = (self.y + dy).clamp(0, self.max_y());
            return format!(r#"{{{},"scroll":true,"y0":0,"y1":0}}"#, self.layout());
        }
        if script.contains("pageNative.pointer(") { r#""default""# } else { "null" }.to_owned()
    }

    // ---- the clock

    /// Sleeps until something is there for the runtime, `ms` have passed or the test wants to act.
    fn sleep(&mut self, ms: f64) {
        self.told_typed = false;
        let end = (self.now + ms).min(self.until.max(self.now));
        loop {
            let said = self.said.iter().map(|e| e.at);
            let next = said.chain(self.typed.iter().map(|e| e.at)).fold(end, f64::min);
            // What the page does before that may say something.
            let ask = self.asked.front().map_or(next, |ask| ask.at);
            let page = self.paints.front().map_or(next, |paint| paint.at).min(ask);
            if page >= next {
                self.advance(next);
                return;
            }
            self.advance(page);
        }
    }

    fn take_event(&mut self) -> Option<WebEvent> {
        let there = self.said.iter().enumerate().filter(|(_, e)| e.at <= self.now);
        if let Some((first, _)) = there.min_by(|(_, a), (_, b)| a.at.total_cmp(&b.at)) {
            return Some(self.said.remove(first).what);
        }
        if self.told_typed || !self.typed.iter().any(|e| e.at <= self.now) {
            return None;
        }
        self.told_typed = true;
        Some(WebEvent::FdReady { token: TTY_TOKEN })
    }

    // ---- the terminal

    fn type_now(&mut self, text: impl Into<String>) {
        self.typed.push(At { at: self.now, what: text.into() });
    }

    /// Ticks over cell row `row`, up when negative.
    fn turn_wheel(&mut self, row: i64, ticks: i64) {
        let button = if ticks < 0 { 64 } else { 65 };
        for _ in 0..ticks.abs() {
            self.type_now(format!("\x1b[<{button};1;{row}M"));
        }
    }

    fn take_typed(&mut self) -> Option<String> {
        let first = self.typed.iter().position(|e| e.at <= self.now)?;
        Some(self.typed.remove(first).what)
    }

    fn reply(&mut self, text: String) {
        self.typed.push(At { at: self.now + self.ack_ms, what: text });
    }

    /// The bytes the runtime writes: cursor moves, the end of a frame, and Kitty's graphics commands.
    fn receive(&mut self, text: &str) {
        let mut rest = text;
        while let Some((_, sequence)) = rest.split_once('\x1b') {
            rest = if let Some(csi) = sequence.strip_prefix('[') {
                let end = csi.find(|c| matches!(c, '\x40'..='\x7e')).expect("a whole control sequence");
                let (args, after) = csi.split_at(end);
                self.control(args, &after[..1]);
                &after[1..]
            } else if let Some(string) = sequence.strip_prefix(['_', ']']) {
                let (body, after) = string.split_once("\x1b\\").expect("a whole string");
                if let Some(command) = body.strip_prefix('G') {
                    self.graphics(command);
                } else if body == "11;?"
                    && let Some(background) = self.background
                {
                    self.reply(format!("\x1b]11;{background}\x1b\\"));
                }
                after
            } else {
                sequence
            };
        }
    }

    fn control(&mut self, args: &str, last: &str) {
        match (last, args) {
            ("H", _) => {
                let row = args.split(';').next().unwrap_or(args);
                self.cursor = row.parse().unwrap_or(1) - 1;
            }
            ("c", "") => self.reply("\x1b[?62c".to_owned()),
            ("n", "5") => self.reply("\x1b[0n".to_owned()),
            ("l", "?2026") => self.frame_done(),
            _ => {}
        }
    }

    fn graphics(&mut self, command: &str) {
        let (head, payload) = command.split_once(';').unwrap_or((command, ""));
        let keys: HashMap<&str, &str> = head.split(',').filter_map(|pair| pair.split_once('=')).collect();
        let key = |name| keys.get(name).copied().unwrap_or_default();
        let num = |name| key(name).parse::<u32>().unwrap_or(0);
        let img = num("i");
        match (key("a"), key("d")) {
            ("q", _) => self.reply(format!("\x1b_Gi={img};OK\x1b\\")),
            ("t", _) => {
                let name = String::from_utf8(STANDARD.decode(payload).unwrap_or_default()).unwrap_or_default();
                match self.shared.remove(&name) {
                    Some(rgba) => {
                        self.images.insert(img, rgba);
                    }
                    None => self.wrong.push(format!("image {img} has no pixels")),
                }
            }
            ("p", _) => {
                let place = num("p");
                self.unplace(img, Some(place));
                let row = self.cursor * CELL_H + num("Y");
                self.placed.push(Placed { img, place, row, src: num("y"), h: num("h") });
                self.fill_cells(img, place, num("h"));
            }
            ("d", "i") => self.unplace(img, Some(num("p")).filter(|place| *place != 0)),
            ("d", "I") => {
                self.unplace(img, None);
                self.images.remove(&img);
            }
            _ => {}
        }
    }

    /// WezTerm writes a cell with the images it had and the new one, and then adds those it had again.
    fn fill_cells(&mut self, img: u32, place: u32, h: u32) {
        for cell in self.cells.iter_mut().skip(self.cursor as usize).take(h.div_ceil(CELL_H) as usize) {
            cell.values_mut().for_each(|times| *times *= 2);
            cell.insert((img, place), 1);
            let drawn: u64 = cell.values().sum();
            if drawn > CELL_IMAGES {
                self.wrong.push(format!("a cell draws {drawn} images"));
            }
        }
    }

    /// Takes a placement of an image away, or all of them.
    fn unplace(&mut self, img: u32, place: Option<u32>) {
        for cell in &mut self.cells {
            cell.retain(|(i, p), _| *i != img || place.is_some_and(|place| *p != place));
        }
        self.placed.retain(|p| p.img != img || place.is_some_and(|place| p.place != place));
    }

    /// The ink of every pane row, 0 where nothing is placed.
    fn screen(&self) -> Vec<u32> {
        let mut out = vec![0; PANE_H as usize];
        for p in &self.placed {
            let Some(rgba) = self.images.get(&p.img) else { continue };
            for (ink, src) in out.iter_mut().skip(p.row as usize).zip(p.src..p.src + p.h) {
                *ink = ink_at(rgba, src);
            }
        }
        out
    }

    /// At the end of a frame the screen shows consecutive rows of the document, wherever the page is by now. The
    /// runtime draws a wheel tick before the page answers it, so a page that does something else may cost one frame
    /// that is not.
    fn frame_done(&mut self) {
        self.frames += 1;
        let rows: Vec<i64> = self.screen().into_iter().map(row_of).collect();
        let bad = rows.windows(2).position(|pair| pair[1] != pair[0] + 1);
        if let Some(above) = bad {
            if self.torn || !self.surprise {
                self.wrong.push(format!(
                    "frame {}: pane row {} shows document row {} below {}",
                    self.frames,
                    above + 1,
                    rows[above + 1],
                    rows[above]
                ));
            }
            self.surprise = false;
        }
        self.torn = bad.is_some();
    }

    /// What is wrong on the screen once nothing has happened for a while: it is not the page's. The film on it is one
    /// frame of the film, whichever it was when the last snapshot was taken.
    fn wrong_in_the_end(&self) -> Vec<String> {
        let mut wrong = Vec::new();
        let mut shown = None;
        for (ink, r) in self.screen().into_iter().zip(0..) {
            let row = self.y + r;
            let mut expected = self.ink(row);
            if self.film == Clip::Endless && in_film(row) {
                let frame = film_of(ink);
                if let Some(above) = shown.replace(frame).filter(|above| *above != frame) {
                    wrong.push(format!("in the end: pane row {r} shows frame {frame} of the film below frame {above}"));
                }
                expected = expected & !FILM_BITS | ink & FILM_BITS;
            }
            if ink != expected {
                wrong.push(format!("in the end: pane row {r} shows document row {}, the page {row}", row_of(ink)));
                break;
            }
        }
        if self.frames == 0 {
            wrong.push("no frame".to_owned());
        }
        wrong
    }
}

/// The page and the terminal, as all the runtime sees of the world.
struct Stage {
    sim: RefCell<Sim>,
    vars: HashMap<&'static str, &'static str>,
}

impl Stage {
    fn new(sim: Sim) -> Stage {
        Stage { sim: RefCell::new(sim), vars: HashMap::new() }
    }

    /// In a pane of Rex.
    fn in_rex(size: Winsize) -> Stage {
        let sim = Sim { size, ..Sim::new(Clip::None, &[1.0], 3.0) };
        Stage { vars: HashMap::from([("REX_BLOCK", "block:1")]), ..Stage::new(sim) }
    }

    fn sim(&self) -> RefMut<'_, Sim> {
        self.sim.borrow_mut()
    }

    /// A preview that has started and shows nothing yet.
    fn started(&self) -> App<'_> {
        let sys = Sys { web: self, plat: self, assets: self, env: self, process: self, stdio: self };
        let mut app = App::new(sys, Mode::Preview, "/a.md");
        app.start_screen().expect("there is a terminal");
        app.page = Some(PAGE);
        app
    }

    /// The page paints for the first time.
    fn first_paint(&self) {
        let mut sim = self.sim();
        let now = sim.now;
        sim.paint(now, Painted::Everything);
    }

    /// Turns of the runtime for `ms`.
    fn pass(&self, app: &mut App<'_>, ms: f64) {
        let end = self.now_ms() + ms;
        self.sim().until = end;
        while self.now_ms() < end {
            app.turn();
        }
    }

    fn frames(&self) -> usize {
        self.sim().frames
    }
}

/// A system that takes what goes to shared memory, for tests of a part that writes frames.
pub fn any_plat() -> impl Plat {
    Stage::new(Sim::new(Clip::None, &[1.0], 3.0))
}

impl Web for Stage {
    fn start(&self) -> Result<(), WebStartFailed> {
        Ok(())
    }

    fn wait(&self, timeout_ms: u32) {
        self.sim().sleep(timeout_ms.into());
    }

    fn next_event(&self) -> Option<WebEvent> {
        self.sim().take_event()
    }

    fn now_ms(&self) -> f64 {
        self.sim.borrow().now
    }

    fn eval(&self, _: ViewId, _: World, _: Eval, script: &str, request: RequestId) {
        let mut sim = self.sim();
        sim.scripts.push(script.to_owned());
        sim.ask(Ask::Eval { request, script: script.to_owned() });
    }

    fn pointer(&self, _: ViewId, pointer: PointerInput) {
        if pointer.kind == PointerKind::Move {
            self.sim().ask(Ask::Hover { at: pointer.y as i64 });
        }
    }

    fn snapshot(&self, _: ViewId, rect: Rect, _: u32, rgba: &mut [u8]) -> Result<FrameInfo, SnapshotFailed> {
        let rows = if rect.h == 0 { PANE_H } else { rect.h };
        put_inks(rgba, &self.sim().snapshot(rect.y.into(), rows));
        Ok(FrameInfo { width: PANE_W, height: rows, ..FrameInfo::default() })
    }

    fn peek(&self, _: ViewId, peek: Peek<'_>) {
        let y = call_args(peek.before, "pageNative.peek(")[0] as i64;
        let row = i64::from(peek.rect.y) + i64::from(peek.skip);
        self.sim().ask(Ask::Peek { request: peek.request, y, row, rows: peek.rows, shm: peek.shm.to_owned() });
    }

    fn peek_take(&self, request: RequestId, into: PeekShot<'_>) -> Result<FrameInfo, PeekFailed> {
        let rgba = self.sim().strips.remove(&request);
        let rgba = rgba.ok_or(PeekFailed { code: -1, info: FrameInfo::default() })?;
        hash_rows(&rgba, PANE_W, 0, 0, into.hashes);
        hash_rows(&rgba, PANE_W, 0, 0, into.masked);
        if !into.rgba.is_empty() {
            into.rgba.copy_from_slice(&rgba);
        }
        let height = rgba.len() as u32 / (PANE_W * 4);
        Ok(FrameInfo { width: PANE_W, height, ..FrameInfo::default() })
    }

    fn watch_fd(&self, _: Fd, _: Token) {}
    fn unwatch_fd(&self, _: Fd) {}
    fn open(&self, _: Role, _: ViewSize, _: &str, _: &str) -> ViewId {
        unreachable!("the test opens no view")
    }
    fn close(&self, _: ViewId) {}
    fn resize(&self, _: ViewId, _: ViewSize) {}
    fn set_dark(&self, _: ViewId, _: bool) {}
    fn set_scale(&self, _: f64) {}
    fn load_url(&self, _: ViewId, _: &str) {}
    fn load_html(&self, _: ViewId, _: &str, _: &str) {}
    fn reload(&self, _: ViewId) {}
    fn go_to(&self, _: ViewId, _: u32) -> bool {
        false
    }
    fn history(&self, _: ViewId) -> Option<String> {
        None
    }
    fn post(&self, _: ViewId, _: &str) {}
    fn reply(&self, _: CallId, _: Result<&str, &str>) {}
    fn respond(&self, _: TaskId, _: u32, _: &str, _: &str) {}
    fn respond_file(&self, _: TaskId, _: &str) {}
    fn decide(&self, _: NavId, _: bool) {}
    fn key(&self, _: ViewId, _: KeyInput<'_>) {}
    fn insert_text(&self, _: ViewId, _: &str) {}
    fn peek_stop(&self) {}
}

impl Plat for Stage {
    fn display_scale(&self, _: Winsize) -> f64 {
        1.0
    }

    fn shm_put(&self, name: &str, data: &[u8]) -> Result<(), Errno> {
        self.sim().shared.insert(name.to_owned(), data.to_vec());
        Ok(())
    }

    fn shm_unlink(&self, name: &str) -> Result<(), Errno> {
        self.sim().shared.remove(name);
        Ok(())
    }

    fn temp_put(&self, _: &[u8]) -> Result<String, Errno> {
        Err(Errno(1))
    }

    fn tty_open(&self) -> Result<Fd, Errno> {
        Ok(TTY)
    }

    fn tty_size(&self, _: Fd) -> Result<Winsize, Errno> {
        Ok(self.sim().size)
    }

    fn read(&self, _: Fd, buf: &mut [u8]) -> Result<usize, Errno> {
        let text = self.sim().take_typed().ok_or(Errno::EAGAIN)?;
        buf[..text.len()].copy_from_slice(text.as_bytes());
        Ok(text.len())
    }

    fn write_all(&self, fd: Fd, bytes: &[u8]) -> Result<(), Errno> {
        if fd == TTY {
            self.sim().receive(std::str::from_utf8(bytes).expect("the runtime writes text"));
        }
        Ok(())
    }

    fn row_hashes(&self, rgba: &[u8], w: u32, out: &mut [u64]) {
        hash_rows(rgba, w, 0, 0, out);
    }

    fn row_hashes_split(&self, rgba: &[u8], w: u32, x0: u32, x1: u32, out: &mut [u64], masked: &mut [u64]) {
        hash_rows(rgba, w, 0, 0, out);
        hash_rows(rgba, w, x0, x1, masked);
    }

    fn pid(&self) -> i32 {
        42
    }
    fn ppid(&self) -> i32 {
        1
    }
    fn clipboard_write(&self, _: &str) -> Result<(), Errno> {
        Ok(())
    }
    fn open_url(&self, _: &str) -> Result<(), Errno> {
        Ok(())
    }
    fn reveal(&self, _: &str) -> Result<(), Errno> {
        Ok(())
    }
    fn watch_path(&self, _: &str, _: Token) -> Result<(), Errno> {
        Ok(())
    }
    fn unwatch_path(&self, _: Token) {}
    fn watch_signal(&self, _: i32) -> Result<(), Errno> {
        Ok(())
    }
    fn tty_raw(&self, _: Fd) -> Result<(), Errno> {
        Ok(())
    }
    fn tty_restore(&self, _: Fd) {}
    fn isatty(&self, _: Fd) -> bool {
        false
    }
    fn crash_reset(&self, _: Fd, _: &str) {}
    fn crash_owned(&self, _: OwnedSlot, _: bool, _: &str) {}
    fn tty_drop_output(&self, _: Fd) {}
    fn tty_ask(&self, _: Fd, _: Fd, _: &str, _: u8, _: u32) -> Result<Vec<u8>, Errno> {
        Ok(Vec::new())
    }
    fn write(&self, _: Fd, _: &[u8]) -> Result<usize, Errno> {
        Ok(0)
    }
    fn write_ended_by(&self) -> Option<i32> {
        None
    }
    fn close(&self, _: Fd) {}
    fn stat(&self, _: &str, _: bool) -> Result<FileStat, Errno> {
        Ok(FileStat::default())
    }
    fn realpath(&self, _: &str) -> Result<String, Errno> {
        Ok(String::new())
    }
    fn readdir(&self, _: &str) -> Result<Vec<String>, Errno> {
        Ok(Vec::new())
    }
    fn mkdir_all(&self, _: &str, _: u32) -> Result<(), Errno> {
        Ok(())
    }
    fn unlink(&self, _: &str) -> Result<(), Errno> {
        Ok(())
    }
    fn rmdir(&self, _: &str) -> Result<(), Errno> {
        Ok(())
    }
    fn executable(&self, _: &str) -> bool {
        false
    }
    fn mkdtemp(&self, _: &str) -> Result<String, Errno> {
        Ok(String::new())
    }
    fn write_path(&self, _: &str, _: &[u8]) -> Result<(), Errno> {
        Ok(())
    }
    fn log_open(&self, _: &str) -> Option<Fd> {
        None
    }
    fn unix_listen(&self, _: &str) -> Result<Fd, Errno> {
        Err(Errno(1))
    }
    fn unix_accept(&self, _: Fd) -> Result<Fd, Errno> {
        Err(Errno(1))
    }
    fn unix_connect(&self, _: &str) -> Result<Fd, Errno> {
        Ok(TTY)
    }
    fn alive(&self, _: i32) -> bool {
        false
    }
    fn hostname(&self) -> Result<String, Errno> {
        Ok(String::new())
    }
    fn sleep_ms(&self, _: u32) {}
    fn cpu_ms(&self) -> f64 {
        0.0
    }
}

impl Assets for Stage {
    fn text(&self, _: Asset) -> &'static str {
        ""
    }
}

impl Env for Stage {
    fn var(&self, name: &str) -> Option<String> {
        self.vars.get(name).map(|value| (*value).to_owned())
    }
    fn vars(&self) -> Vec<(String, String)> {
        self.vars.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
    }
}

impl Process for Stage {
    fn run(&self, bin: &str, _: &[&str], _: Option<&str>, _: u32) -> std::io::Result<Output> {
        unreachable!("a preview runs no program, but wanted {bin}")
    }
    fn self_path(&self) -> std::io::Result<String> {
        Ok("/tmdr".to_owned())
    }
}

impl Stdio for Stage {
    fn print_out(&self, _: &str) {}
    fn print_err(&self, _: &str) {}
}

// ---- the runs

#[derive(Clone, Copy, Debug)]
enum Act {
    Wheel { ticks: i64 },
    WheelAt { row: i64, ticks: i64 },
    Point { row: i64 },
    Edit { rows: i64 },
    Wait { ms: u32 },
}

/// Runs the preview through `acts` and answers what was wrong on the screen: a frame of rows that do not belong
/// together, or a screen that is not the page's once nothing has happened for a while.
fn play_with(film: Clip, acts: &[Act], costs: &[f64], ack_ms: f64) -> Vec<String> {
    let stage = Stage::new(Sim::new(film, costs, ack_ms));
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 400.0);
    for act in acts {
        match *act {
            Act::Wheel { ticks } => stage.sim().turn_wheel(1, ticks),
            Act::WheelAt { row, ticks } => stage.sim().turn_wheel(row, ticks),
            Act::Point { row } => stage.sim().type_now(format!("\x1b[<35;1;{row}M")),
            Act::Edit { rows } => stage.sim().ask(Ask::Edit { rows }),
            Act::Wait { ms } => stage.pass(&mut app, ms.into()),
        }
    }
    // Longer than the page can be behind.
    stage.pass(&mut app, 20000.0);
    let mut sim = stage.sim();
    let mut wrong = std::mem::take(&mut sim.wrong);
    wrong.extend(sim.wrong_in_the_end());
    let known = &app.screen.bands.imgs;
    let left = sim.images.keys().filter(|img| !known.iter().any(|known| known.id.0 == **img)).count();
    if left > 0 {
        wrong.push(format!("in the end: the terminal keeps {left} images the runtime has forgotten"));
    }
    wrong
}

fn play(acts: &[Act], costs: &[f64]) {
    assert_eq!(play_with(Clip::None, acts, costs, 3.0), Vec::<String>::new());
}

#[test]
fn a_scroll_down_and_back_up_shows_the_page() {
    let acts: Vec<Act> =
        [2, 2, 2, 2, -2, -2, -2].into_iter().flat_map(|ticks| [Act::Wheel { ticks }, Act::Wait { ms: 60 }]).collect();
    play(&acts, &[1.0]);
}

// A snapshot falls due while the page still owes the answer to the first wheel call, which says where it scrolled to.
// The page takes the snapshot after that scroll, so its rows are not those of the offset the runtime knows.
#[test]
fn a_snapshot_at_an_offset_the_page_has_not_told_leaves_no_rows_for_a_later_scroll() {
    let mut acts = vec![Act::Point { row: 3 }, Act::Wait { ms: 30 }, Act::Wheel { ticks: 2 }, Act::Wait { ms: 600 }];
    acts.extend(
        [2, 2, 2, 2, -2, -2, -2, -2].into_iter().flat_map(|ticks| [Act::Wheel { ticks }, Act::Wait { ms: 60 }]),
    );
    // The pointer's hover and cursor are quick; the wheel call that follows them takes 400 ms.
    let mut costs = [1.0; 12];
    costs[5] = 400.0;
    for _ in 0..costs.len() {
        costs.rotate_left(1);
        play(&acts, &costs);
    }
}

/// The page changes, so that no rows are taken ahead for a while, and scrolls to row 160.
const SCROLLED_SOON_AFTER_A_CHANGE: [Act; 6] = [
    Act::Edit { rows: LONG },
    Act::Wait { ms: 40 },
    Act::Wheel { ticks: 2 },
    Act::Wait { ms: 20 },
    Act::Wheel { ticks: 2 },
    Act::Wait { ms: 20 },
];

// The runtime draws the tick as a scroll of the page, with a strip of rows it took from a page that had not moved.
#[test]
fn a_tick_that_scrolls_a_box_in_the_page_leaves_no_rows_for_a_later_scroll() {
    let mut acts = SCROLLED_SOON_AFTER_A_CHANGE.to_vec();
    acts.extend([Act::WheelAt { row: 10, ticks: 2 }, Act::Wait { ms: 20 }]);
    acts.extend([Act::Wheel { ticks: 2 }, Act::Wait { ms: 20 }]);
    play(&acts, &[1.0]);
}

// A tick of a whole pane reuses no rows, so its one snapshot shows the page where it stayed.
#[test]
fn a_tick_of_a_whole_pane_that_scrolls_a_box_in_the_page_leaves_no_rows_for_a_later_scroll() {
    let mut acts = SCROLLED_SOON_AFTER_A_CHANGE.to_vec();
    acts.extend([Act::WheelAt { row: 10, ticks: 4 }, Act::Wait { ms: 20 }]);
    acts.extend([Act::Wheel { ticks: 1 }, Act::Wait { ms: 20 }].repeat(4));
    play(&acts, &[1.0]);
}

// The page got shorter and has not painted yet, so the runtime still counts on its old length.
#[test]
fn a_tick_past_the_end_of_a_page_that_got_shorter_leaves_no_rows_for_the_next_frame() {
    let mut acts = SCROLLED_SOON_AFTER_A_CHANGE.to_vec();
    acts.extend([Act::Edit { rows: SHORT }, Act::Wait { ms: 3 }]);
    acts.extend([Act::Wheel { ticks: 3 }, Act::Wait { ms: 20 }]);
    play(&acts, &[1.0]);
}

/// Something done and a short wait after it.
fn step() -> impl Strategy<Value = [Act; 2]> {
    let act = prop_oneof![
        1 => (1..10i64).prop_map(|row| Act::Point { row }),
        1 => prop_oneof![Just(LONG), Just(SHORT)].prop_map(|rows| Act::Edit { rows }),
        1 => (100..700u32).prop_map(|ms| Act::Wait { ms }),
        1 => (-6..6i64).prop_map(|ticks| Act::Wheel { ticks }),
        1 => (1..10i64, -6..7i64).prop_map(|(row, ticks)| Act::WheelAt { row, ticks }),
        2 => (-2..3i64).prop_map(|ticks| Act::Wheel { ticks }),
    ];
    (act, 1..90u32).prop_map(|(act, ms)| [act, Act::Wait { ms }])
}

/// Milliseconds a thing asked of the page takes: one in four is slow.
fn cost() -> impl Strategy<Value = f64> {
    prop_oneof![3 => 1..6u32, 1 => 50..700u32].prop_map(f64::from)
}

/// The same 320 runs every time, so that a check of an unrelated change cannot fail by chance. With PROPTEST_CASES, as
/// many new ones as it says.
fn runs() -> ProptestConfig {
    if std::env::var_os("PROPTEST_CASES").is_some() {
        return ProptestConfig::default();
    }
    ProptestConfig { rng_seed: RngSeed::Fixed(1), ..ProptestConfig::with_cases(320) }
}

proptest! {
    #![proptest_config(runs())]

    #[test]
    fn whatever_is_done_and_however_slow_the_page_is_every_frame_is_one_piece_of_the_page(
        steps in prop::collection::vec(step(), 2..14),
        costs in prop::collection::vec(cost(), 1..9),
        ack_ms in 1..40u32,
        film in prop_oneof![Just(Clip::None), Just(Clip::Endless)],
    ) {
        prop_assert_eq!(play_with(film, &steps.concat(), &costs, ack_ms.into()), Vec::<String>::new());
    }
}

/// Found by the random test above. The wheel answer that tells of the new end is there when the snapshot is, so the second
/// frame must not trust the old offset.
#[test]
fn a_page_that_gets_shorter_while_it_scrolls_costs_one_torn_frame_at_most() {
    let acts = [
        Act::Wait { ms: 11 },
        Act::WheelAt { row: 1, ticks: 5 },
        Act::Wait { ms: 2 },
        Act::Wheel { ticks: 2 },
        Act::Wait { ms: 52 },
        Act::Edit { rows: SHORT },
        Act::Wait { ms: 151 },
        Act::WheelAt { row: 1, ticks: 1 },
        Act::Wait { ms: 1 },
    ];
    assert_eq!(play_with(Clip::None, &acts, &[4.0, 93.0, 2.0], 9.0), Vec::<String>::new());
}

/// What a page does while nobody touches it: the frames that reach the terminal, and the things asked of the page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Idle {
    frames: usize,
    asks: usize,
}

/// Ten seconds of a page with a film that nobody touches, `scroll` ticks down from the top.
fn idle(film: Clip, scroll: i64) -> Idle {
    let stage = Stage::new(Sim::new(film, &[1.0], 3.0));
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 400.0);
    stage.sim().turn_wheel(1, scroll);
    stage.pass(&mut app, 5000.0);
    let was = Idle { frames: stage.frames(), asks: stage.sim().asks };
    stage.pass(&mut app, 10000.0);
    let sim = stage.sim();
    assert_eq!(sim.wrong, Vec::<String>::new());
    Idle { frames: sim.frames - was.frames, asks: sim.asks - was.asks }
}

// WezTerm draws nothing more once its cells hold thousands of images.
#[test]
fn an_animated_image_does_not_pile_up_in_the_cells_it_shares_with_the_text_around_it() {
    assert_eq!(play_with(Clip::Endless, &[Act::Wheel { ticks: 1 }], &[1.0], 3.0), Vec::<String>::new());
}

// The page changes below the pane, where only the rows taken ahead show it.
#[test]
fn an_edit_that_no_pane_row_shows_takes_its_old_rows_out_of_the_terminal() {
    let stage = Stage::new(Sim::new(Clip::None, &[1.0], 3.0));
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 2000.0);
    let held = stage.sim().images.len();
    assert!(held > 1);
    for _ in 0..5 {
        stage.first_paint();
        stage.pass(&mut app, 2000.0);
    }
    assert_eq!(stage.sim().images.len(), held);
}

// Over a slow link a look takes long, and the rest after it is longer than the film's own round.
#[test]
fn an_animated_image_goes_on_in_a_slow_terminal() {
    let stage = Stage::new(Sim::new(Clip::Endless, &[1.0], 500.0));
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 20000.0);
    let was = stage.frames();
    stage.pass(&mut app, 20000.0);
    assert!(stage.frames() >= was + 5, "{} frames", stage.frames() - was);
}

// What the terminal answers after tmdr has gone would show up at the shell's prompt.
#[test]
fn quitting_waits_for_what_the_terminal_still_answers() {
    let stage = Stage::new(Sim::new(Clip::Endless, &[1.0], 300.0));
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 2000.0);
    while app.screen.presenter.ack.is_none() {
        stage.pass(&mut app, 10.0);
    }
    stage.sim().type_now("q");
    stage.pass(&mut app, 20.0);
    assert_eq!(app.exit, Some(0));
    assert_eq!(stage.sim().typed.len(), 1);
    stage.sim().until = f64::INFINITY;
    app.stop();
    assert_eq!(stage.sim().typed.len(), 0);
}

#[test]
fn quitting_inside_tmux_waits_only_until_tmux_answers() {
    let stage = Stage::new(Sim::new(Clip::Endless, &[1.0], 300.0));
    let mut app = stage.started();
    stage.pass(&mut app, 2000.0);
    app.screen.presenter.ack = Some(crate::frames::present::TMUX_ACK);
    stage.sim().type_now("\x1b[0n");
    let before = stage.now_ms();
    stage.sim().until = f64::INFINITY;
    app.stop();
    assert!(stage.now_ms() - before < 100.0, "{} ms", stage.now_ms() - before);
}

// ctrl+shift+c is the copy key of terminals on Linux. Ghostty passes it on when it has nothing to copy itself.
#[test]
fn ctrl_shift_c_does_not_quit() {
    let stage = Stage::new(Sim::new(Clip::None, &[1.0], 3.0));
    let mut app = stage.started();
    stage.first_paint();
    stage.sim().type_now("\x1b[99;6u");
    stage.pass(&mut app, 100.0);
    assert_eq!(app.exit, None);
    let asked = stage.sim().scripts.iter().any(|script| script.contains("pageNative.selection()"));
    assert!(asked);
    stage.sim().type_now("\x1b[99;5u");
    stage.pass(&mut app, 100.0);
    assert_eq!(app.exit, Some(0));
}

// The page says nothing when an animated image shows its next frame.
#[test]
fn an_animated_image_in_view_moves_by_itself() {
    let film = idle(Clip::Endless, 0);
    // A hundred frames of the film.
    assert!((90..=100).contains(&film.frames), "{film:?}");
    assert!(film.asks <= 110, "{film:?}");
}

#[test]
fn a_page_with_no_animated_image_in_view_is_left_alone() {
    assert_eq!(idle(Clip::None, 0), Idle { frames: 0, asks: 0 });
    assert_eq!(idle(Clip::Endless, 10), Idle { frames: 0, asks: 0 });
}

#[test]
fn an_animated_image_that_has_ended_is_left_alone() {
    assert_eq!(idle(Clip::Once, 0), Idle { frames: 0, asks: 0 });
}

/// Things asked of a page while the wheel turns over it for three seconds, a tick every 30 ms.
fn asked_in_scroll(film: Clip) -> usize {
    let stage = Stage::new(Sim::new(film, &[1.0], 3.0));
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 2000.0);
    let was = stage.sim().asks;
    for ticks in [1, -1].repeat(50) {
        stage.sim().turn_wheel(1, ticks);
        stage.pass(&mut app, 30.0);
    }
    stage.sim().asks - was
}

// Its frames wait until the page is left alone, so none is in the way of a tick.
#[test]
fn an_animated_image_takes_no_turn_while_the_page_scrolls() {
    // One look may come before the first tick.
    assert!(asked_in_scroll(Clip::Endless) <= asked_in_scroll(Clip::None) + 1);
}

// The view is an empty white page until the document is in it.
#[test]
fn a_wheel_tick_before_the_page_has_painted_shows_nothing() {
    let stage = Stage::in_rex(OWN_SIZE);
    let mut app = stage.started();
    for _ in 0..10 {
        stage.sim().turn_wheel(1, 1);
        stage.pass(&mut app, 30.0);
    }
    assert_eq!(stage.frames(), 0);
    stage.first_paint();
    stage.pass(&mut app, 400.0);
    assert!(stage.frames() > 0);
}

#[test]
fn the_first_frame_in_a_new_rex_pane_waits_for_the_panes_own_size() {
    let stage = Stage::in_rex(STAND_IN);
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 400.0);
    assert_eq!(stage.frames(), 0);
    stage.sim().size = OWN_SIZE;
    app.terminal_resized();
    stage.pass(&mut app, 60.0);
    assert!(stage.frames() > 0);
}

#[test]
fn a_block_waits_for_its_own_size_too() {
    let mut stage = Stage::new(Sim::new(Clip::None, &[1.0], 3.0));
    stage.vars.extend([("PIXEL_TERMINAL_STREAM", "/t.sock"), ("PIXEL_TERMINAL_SIZE", "80x24,640x384")]);
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 400.0);
    assert_eq!(stage.frames(), 0);
    stage.sim().type_now("\x1b[48;10;2;160;4t");
    stage.pass(&mut app, 60.0);
    assert!(stage.frames() > 0);
}

#[test]
fn a_rex_pane_that_keeps_its_first_size_is_shown_all_the_same() {
    let stage = Stage::in_rex(STAND_IN);
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, SIZE_WAIT_MS + 100.0);
    assert!(stage.frames() > 0);
}

// Rex tells a plugin the size it has already when it wants everything drawn again.
#[test]
fn a_size_report_on_a_socket_draws_everything_again() {
    let mut stage = Stage::new(Sim::new(Clip::None, &[1.0], 3.0));
    stage.vars.extend([("PIXEL_TERMINAL_STREAM", "/t.sock"), ("PIXEL_TERMINAL_SIZE", "2x10,4x160")]);
    let mut app = stage.started();
    stage.first_paint();
    stage.pass(&mut app, 1000.0);
    assert_eq!(stage.sim().wrong_in_the_end(), [""; 0]);

    stage.sim().images.clear();
    stage.sim().placed.clear();
    stage.sim().type_now("\x1b[48;10;2;160;4t");
    stage.pass(&mut app, 100.0);
    assert_eq!(stage.sim().wrong_in_the_end(), [""; 0]);

    let frames = stage.frames();
    stage.pass(&mut app, 1000.0);
    assert_eq!(stage.frames(), frames, "once is enough");
}

// Terminals report a change between light and dark, and say nothing when one dark theme replaces another.
#[test]
fn focus_asks_for_the_colours_again() {
    let stage = Stage::in_rex(OWN_SIZE);
    stage.sim().background = Some("rgb:1414/1414/1414");
    let mut app = stage.started();
    stage.pass(&mut app, 100.0);
    assert_eq!(app.colors.background, Some(Rgb(0x141414)));
    stage.sim().background = Some("rgb:0b0b/1f1f/2e2e");
    stage.sim().type_now("\x1b[I");
    stage.pass(&mut app, 100.0);
    assert_eq!(app.colors.background, Some(Rgb(0x0b1f2e)));
}

#[test]
fn a_paste_whose_end_never_comes_holds_the_keys_back_for_a_second_at_most() {
    let stage = Stage::in_rex(OWN_SIZE);
    let mut app = stage.started();
    stage.pass(&mut app, 100.0);
    stage.sim().type_now("\x1b[200~quit");
    stage.pass(&mut app, 900.0);
    assert_eq!(app.exit, None);
    stage.pass(&mut app, 200.0);
    stage.sim().type_now("q");
    stage.pass(&mut app, 50.0);
    assert_eq!(app.exit, Some(0));
}

#[test]
fn the_page_grows_and_shrinks_with_the_terminals_text() {
    let stage = Stage::in_rex(OWN_SIZE);
    let mut app = stage.started();
    let mut scale_at = |cell: u32| {
        stage.sim().type_now(format!("\x1b[6;{cell};2t"));
        stage.pass(&mut app, 20.0);
        (app.screen.scale, app.page_size.css_h)
    };
    assert_eq!(scale_at(16), (1.0, 160));
    assert_eq!(scale_at(24), (1.5, 106));
    // Moved to a display with twice the scale, where the cells are not twice as high to the pixel.
    assert_eq!(scale_at(33), (2.0, 80));
    assert_eq!(scale_at(16), (1.0, 160));
}

#[test]
fn a_size_that_was_no_panes_own_says_nothing_about_the_text() {
    let stage = Stage::in_rex(STAND_IN);
    let mut app = stage.started();
    stage.sim().type_now("\x1b[6;16;8t");
    stage.pass(&mut app, 20.0);
    stage.sim().type_now("\x1b[48;60;90;2160;1620t\x1b[6;36;18t");
    stage.pass(&mut app, 20.0);
    assert_eq!(app.screen.scale, 1.0);
}

#[test]
fn everything_is_selected_and_the_selection_copied_with_cmd_or_with_alt_where_cmd_does_not_arrive() {
    for (select, copy, kitty_keys) in
        [("\x1b[97;9u", "\x1b[99;9u", true), ("\x1ba", "\x1bc", false), ("\x1b[97;3u", "\x1b[99;3u", true)]
    {
        let stage = Stage::in_rex(OWN_SIZE);
        let mut app = stage.started();
        if kitty_keys {
            stage.sim().type_now("\x1b[?1u");
        }
        stage.pass(&mut app, 50.0);
        let mut asks = |keys: &str, call: &str| {
            stage.sim().scripts.clear();
            stage.sim().type_now(keys);
            stage.pass(&mut app, 20.0);
            stage.sim().scripts.iter().any(|script| script.contains(call))
        };
        let expected = !(kitty_keys && copy.ends_with("3u"));
        assert_eq!(asks(select, "selectAll"), expected, "{select:?}");
        assert_eq!(asks(copy, "pageNative.selection()"), expected, "{copy:?}");
    }
}
