//! The band model of packages/tmdr-native/DESIGN.md 6.2: what the terminal shows, as full-width slices of uploaded images, and the
//! plans that turn a scroll or a snapshot into the fewest new pixels. Pure: no terminal, no web view. frame.rs
//! takes the snapshots and present.rs writes the commands.
//!
//! Rows are device pixels. The pane is `w` x `h`. Rows [0, pin) are pinned to the pane (the sticky header); every row
//! below shows the document row `y + row`, where `y` is the root scroller's offset in device pixels. An image keeps,
//! per segment, which document rows it holds, so a scroll is placements of images the terminal already has (Moved,
//! or back over content shown before), plus a strip snapshot of what no image holds.
//!
//! Something pinned may also float over rows that scroll, as the outline button does when the header is hidden: a
//! sprite, placed above the bands, over pane rows [mask_top, over) and columns the caller keeps. Its columns are left
//! out of those rows' hashes (`masked`), and no snapshot row above `over` is a document row anywhere else.
//!
//! An image is `cacheable` while the page has not changed since it was taken: any change but a scroll or a hover
//! makes every image only as good as the rows the screen shows of it, which a diff checked.

#![expect(clippy::ptr_arg, unused_variables, reason = "not ported yet")]

use crate::term::ImageId;

/// More bands than this make one whole image instead.
pub const MAX_BANDS: usize = 24;
/// More than this at the settle and the thinnest neighbours are joined, so the next changes find room.
pub const SETTLED_BANDS: usize = 12;
/// The most bands an animated image is shown with.
pub const FILM_BANDS: usize = 3;
/// Changed runs this close join into one, so a frame of many small changes makes few bands.
pub const JOIN_ROWS: u32 = 8;
/// Image ids of bands start here, away from the probes', the flat frames' (1, 2) and tmux's (16 to 255).
pub const FIRST_BAND_IMAGE: u32 = 20000;

/// A placement of an image in the terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlaceId(pub u32);

impl PlaceId {
    /// A band that `Bands::commit` has not placed yet.
    pub const NEW: PlaceId = PlaceId(0);
}

/// Image rows [src, src + h) shown at pane rows [dst, dst + h), as placement `place` of image `img`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Band {
    pub img: ImageId,
    pub place: PlaceId,
    pub src: u32,
    pub dst: u32,
    pub h: u32,
}

/// Image rows [row, row + h) were pane rows of a snapshot taken at offset `y`, whose row `row` showed document row
/// `doc`; the first `pinned` of them were the pinned header, or under the sprite, and are good only at that offset.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seg {
    pub row: u32,
    pub h: u32,
    pub doc: i64,
    pub pinned: u32,
    pub y: i64,
}

/// An image the terminal holds. `hashes` hash its rows whole, `masked` without the sprite's columns.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Img {
    pub id: ImageId,
    pub h: u32,
    pub segs: Vec<Seg>,
    pub hashes: Vec<u64>,
    pub masked: Vec<u64>,
    pub cacheable: bool,
    pub used: u64,
}

/// Image rows [src, src + h) show document rows [doc, doc + h).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub img: ImageId,
    pub src: u32,
    pub doc: i64,
    pub h: u32,
}

/// Pane rows [row, row + h).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Run {
    pub row: u32,
    pub h: u32,
}

/// Document rows [doc, doc + rows) that no image holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Missing {
    pub doc: i64,
    pub rows: u32,
}

/// What turns the old screen into the new one. The caller writes the upload, then these, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cmd {
    Unplace { img: ImageId, place: PlaceId },
    Place { band: Band },
    Free { img: ImageId },
}

/// The bands of a planned screen, and the pane rows that need new pixels.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub bands: Vec<Band>,
    pub runs: Vec<Run>,
}

/// How far beyond the screen rows are taken ahead of a scroll: the document rows [lo, hi), and the rows of one strip.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Window {
    pub lo: i64,
    pub hi: i64,
    pub strip: u32,
}

#[derive(Clone, Debug)]
pub struct Bands {
    pub w: u32,
    pub h: u32,
    pub pin: u32,
    /// The sprite's rows, [mask_top, over); none when over <= mask_top.
    pub mask_top: u32,
    pub over: u32,
    pub y: i64,
    pub bands: Vec<Band>,
    pub imgs: Vec<Img>,
    /// The hash of each pane row as the terminal shows it.
    pub front: Vec<u64>,
    pub next_img: u32,
    pub next_place: u32,
    pub seq: u64,
    /// The bands describe the screen. False before the first frame, after a resize and after a lost frame: the next
    /// frame is one whole image.
    pub valid: bool,
    /// Images the terminal holds that no longer belong to the model (a resize, a lost frame): freed by the next frame.
    pub orphans: Vec<ImageId>,
    /// The last scroll went down: rows below are wanted before rows above.
    pub down: bool,
}

impl Default for Bands {
    fn default() -> Bands {
        todo!("bands.blood Bands.new")
    }
}

impl Bands {
    /// Forgets the screen: every image is freed by the next frame, which is whole.
    pub fn reset(&mut self) {
        todo!("bands.blood Bands.reset")
    }

    /// Every image is only as good as the rows the screen shows of it: the page changed in a way no diff saw off
    /// screen.
    pub fn invalidate(&mut self) {
        todo!("bands.blood Bands.invalidate")
    }

    /// Document rows [d0, d1) show something else now (a hover, an image that painted late): no image counts for them
    /// any more. The bands on screen stay.
    pub fn forget_docs(&mut self, d0: i64, d1: i64) {
        todo!("bands.blood Bands.forget_docs")
    }

    pub fn new_image_id(&mut self) -> ImageId {
        todo!("bands.blood Bands.new_image_id")
    }

    /// Bytes the images take in the terminal.
    pub fn bytes(&self) -> u64 {
        todo!("bands.blood Bands.bytes")
    }

    /// Rows above this are no document rows: the pinned header, and the rows the sprite floats over.
    pub fn top(&self) -> u32 {
        todo!("bands.blood Bands.top")
    }

    /// Whether pane row `r` is hashed without the sprite's columns.
    pub fn masked_row(&self, r: u32) -> bool {
        todo!("bands.blood Bands.masked_row")
    }

    /// Where the document rows of a screen at offset `y2` can come from: the content rows the screen shows (checked),
    /// then every cacheable image. Rows under the sprite count only in an image taken at `y2` itself: the sprite is in
    /// them.
    pub fn spans(&self, y2: i64) -> Vec<Span> {
        todo!("bands.blood Bands.spans")
    }

    /// The bands of the screen scrolled to `y2` with the pinned rows kept, and the pane rows no image holds. New bands
    /// have `PlaceId::NEW`.
    pub fn plan_scroll(&self, y2: i64) -> Plan {
        todo!("bands.blood Bands.plan_scroll")
    }

    /// The window around the screen when the largest offset is `max_y`.
    pub fn window(&self, max_y: i64, strip: u32) -> Window {
        todo!("bands.blood Bands.window")
    }

    /// The document rows nearest the screen that no image holds, at most a strip of them, the way of the last scroll
    /// first.
    pub fn missing(&self, w: Window) -> Option<Missing> {
        todo!("bands.blood Bands.missing")
    }

    /// Whether `rows` more rows fit `budget` bytes once the images outside the window are gone.
    pub fn room(&self, w: Window, rows: u32, budget: u64) -> bool {
        todo!("bands.blood Bands.room")
    }

    /// A snapshot of the whole pane at the screen's offset, as row hashes: the bands of the rows that hash as the
    /// screen shows them (Same), and the runs that changed. With nothing valid, everything changed.
    pub fn plan_diff(&self, hashes: &[u64], masked: &[u64]) -> Plan {
        todo!("bands.blood Bands.plan_diff")
    }

    /// plan_diff for the pane rows `film` of an animated image, whose every frame changes others. When its rows would
    /// come from more than FILM_BANDS images they all come new: each of those images takes the terminal the room of a
    /// frame.
    pub fn plan_film(&self, hashes: &[u64], masked: &[u64], film: Run) -> Plan {
        todo!("bands.blood Bands.plan_film")
    }

    /// Pane row `r`'s hash as the front keeps it: masked in the sprite's rows.
    pub fn row_hash(&self, hashes: &[u64], masked: &[u64], r: u32) -> u64 {
        todo!("bands.blood Bands.row_hash")
    }

    /// The current bands without the rows of `runs`, cut where a run crosses them.
    pub fn clip_out(&self, runs: &[Run]) -> Vec<Band> {
        todo!("bands.blood Bands.clip_out")
    }

    /// Adds an uploaded image: `segs` say which document rows its rows hold, `hashes` and `masked` hash its rows.
    pub fn add_image(&mut self, id: ImageId, h: u32, segs: Vec<Seg>, hashes: Vec<u64>, masked: Vec<u64>) {
        todo!("bands.blood Bands.add_image")
    }

    /// Makes `next` the screen at offset `y2`: new bands get placement ids, the commands that turn the old screen into
    /// the new one come out in order (unplace, place, free), the front hashes follow, and images past `budget` bytes
    /// that no band shows are freed, the farthest from the screen first, as are images that are neither shown nor
    /// cacheable.
    pub fn commit(&mut self, next: Vec<Band>, y2: i64, budget: u64) -> Vec<Cmd> {
        todo!("bands.blood Bands.commit")
    }

    /// After a diff frame the rows on screen are what the page shows: an image a change made stale is good again for
    /// the rows of it that the screen shows, and holds no others.
    pub fn keep_shown(&mut self) {
        todo!("bands.blood Bands.keep_shown")
    }

    /// Frees images no band shows: those that are not cacheable at once, the rest when over the budget, the farthest
    /// from the screen first and of two as far the least recently used.
    pub fn evict(&mut self, budget: u64, cmds: &mut Vec<Cmd>) {
        todo!("bands.blood Bands.evict")
    }

    pub fn shows(&self, img: ImageId) -> bool {
        todo!("bands.blood Bands.shows")
    }
}

/// Bands of `next` equal to one of `old` (same image and rows) keep its placement.
pub fn keep_places(old: &[Band], next: Vec<Band>) -> Vec<Band> {
    todo!("bands.blood keep_places")
}

/// `bands` without the rows of `runs`, cut where a run crosses them.
pub fn clip_bands(bands: &[Band], runs: &[Run]) -> Vec<Band> {
    todo!("bands.blood clip_bands")
}

/// Runs sorted by row, with overlapping and touching ones joined.
pub fn merge_runs(runs: Vec<Run>) -> Vec<Run> {
    todo!("bands.blood merge_runs")
}

/// When `bands` (sorted by row) and `gaps` would make more than `most` bands, the rows of the run of consecutive bands
/// below `pin` with the fewest rows whose new snapshot brings the count down to `keep`; else none.
pub fn compact_run(bands: &[Band], gaps: usize, pin: u32, most: usize, keep: usize) -> Option<Run> {
    todo!("bands.blood compact_run")
}

/// The bands of an image made of `runs` stacked in order from its row 0.
pub fn run_bands(img: ImageId, runs: &[Run]) -> Vec<Band> {
    todo!("bands.blood run_bands")
}

/// The segments of an image made of pane rows `runs` of a snapshot taken at offset `y` with `pin` pinned rows.
pub fn run_segs(runs: &[Run], y: i64, pin: u32) -> Vec<Seg> {
    todo!("bands.blood run_segs")
}

/// Sorted by pane row.
pub fn sort_bands(bands: &mut [Band]) {
    todo!("bands.blood sort_bands")
}
