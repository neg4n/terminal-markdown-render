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
/// Image and placement ids start over after this one.
const LAST_ID: u32 = 4_000_000_000;
/// An offset no image was taken at, for `spans`: only the rows good at any offset.
const NO_OFFSET: i64 = -1;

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

impl Band {
    /// The pane row after its last one.
    fn end(&self) -> u32 {
        self.dst + self.h
    }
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

impl Seg {
    fn doc_end(&self) -> i64 {
        self.doc + i64::from(self.h)
    }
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

impl Span {
    fn doc_end(&self) -> i64 {
        self.doc + i64::from(self.h)
    }
}

/// Pane rows [row, row + h).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Run {
    pub row: u32,
    pub h: u32,
}

impl Run {
    /// The pane row after its last one.
    pub fn end(self) -> u32 {
        self.row + self.h
    }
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
        Bands {
            w: 0,
            h: 0,
            pin: 0,
            mask_top: 0,
            over: 0,
            y: 0,
            bands: Vec::new(),
            imgs: Vec::new(),
            front: Vec::new(),
            next_img: FIRST_BAND_IMAGE,
            next_place: 1,
            seq: 0,
            valid: false,
            orphans: Vec::new(),
            down: true,
        }
    }
}

impl Bands {
    /// Forgets the screen: every image is freed by the next frame, which is whole.
    pub fn reset(&mut self) {
        self.orphans.extend(self.imgs.drain(..).map(|img| img.id));
        self.bands.clear();
        self.front.clear();
        self.valid = false;
    }

    /// Every image is only as good as the rows the screen shows of it: the page changed in a way no diff saw off
    /// screen.
    pub fn invalidate(&mut self) {
        for img in &mut self.imgs {
            img.cacheable = false;
        }
    }

    /// Document rows [d0, d1) show something else now (a hover, an image that painted late): no image counts for them
    /// any more. The bands on screen stay.
    pub fn forget_docs(&mut self, d0: i64, d1: i64) {
        if d1 <= d0 {
            return;
        }
        for img in &mut self.imgs {
            if !img.segs.iter().any(|seg| seg.doc < d1 && d0 < seg.doc_end()) {
                continue;
            }
            let mut segs = Vec::with_capacity(img.segs.len() + 1);
            for seg in &img.segs {
                let end = seg.doc_end();
                if seg.doc >= d1 || d0 >= end {
                    segs.push(*seg);
                    continue;
                }
                if seg.doc < d0 {
                    let h = (d0 - seg.doc) as u32;
                    segs.push(Seg { h, pinned: seg.pinned.min(h), ..*seg });
                }
                if d1 < end {
                    let cut = (d1 - seg.doc) as u32;
                    segs.push(Seg {
                        row: seg.row + cut,
                        h: seg.h - cut,
                        doc: d1,
                        pinned: seg.pinned.saturating_sub(cut),
                        y: seg.y,
                    });
                }
            }
            if segs.is_empty() {
                img.cacheable = false;
            }
            img.segs = segs;
        }
    }

    pub fn new_image_id(&mut self) -> ImageId {
        let id = ImageId(self.next_img);
        self.next_img = if self.next_img >= LAST_ID { FIRST_BAND_IMAGE } else { self.next_img + 1 };
        id
    }

    /// Bytes the images take in the terminal.
    pub fn bytes(&self) -> u64 {
        self.imgs.iter().map(|img| u64::from(self.w) * u64::from(img.h) * 4).sum()
    }

    /// Rows above this are no document rows: the pinned header, and the rows the sprite floats over.
    pub fn top(&self) -> u32 {
        self.pin.max(self.over)
    }

    /// Whether pane row `r` is hashed without the sprite's columns.
    pub fn masked_row(&self, r: u32) -> bool {
        r >= self.mask_top && r < self.over
    }

    /// Where the document rows of a screen at offset `y2` can come from: the content rows the screen shows (checked),
    /// then every cacheable image. Rows under the sprite count only in an image taken at `y2` itself: the sprite is in
    /// them.
    pub fn spans(&self, y2: i64) -> Vec<Span> {
        let mut out = Vec::new();
        let top = self.top();
        for band in &self.bands {
            if band.end() <= top {
                continue;
            }
            let skip = top.saturating_sub(band.dst);
            out.push(Span {
                img: band.img,
                src: band.src + skip,
                doc: self.y + i64::from(band.dst + skip),
                h: band.h - skip,
            });
        }
        for img in self.imgs.iter().filter(|img| img.cacheable) {
            for seg in &img.segs {
                let mut skip = seg.pinned;
                if seg.y == y2 {
                    skip = skip.min((i64::from(self.pin) - (seg.doc - seg.y)).max(0) as u32);
                }
                if skip >= seg.h {
                    continue;
                }
                out.push(Span { img: img.id, src: seg.row + skip, doc: seg.doc + i64::from(skip), h: seg.h - skip });
            }
        }
        out
    }

    /// The bands of the screen scrolled to `y2` with the pinned rows kept, and the pane rows no image holds. New bands
    /// have `PlaceId::NEW`.
    pub fn plan_scroll(&self, y2: i64) -> Plan {
        let mut bands = Vec::new();
        let mut gaps = Vec::new();
        for band in &self.bands {
            if band.dst >= self.pin {
                continue;
            }
            if band.end() <= self.pin {
                bands.push(*band);
            } else {
                bands.push(Band { place: PlaceId::NEW, h: self.pin - band.dst, ..*band });
            }
        }
        let spans = self.spans(y2);
        let mut r = self.pin;
        while r < self.h {
            let d = y2 + i64::from(r);
            // The span that holds the row and goes on the longest, and how many rows it has from there.
            let mut best = None;
            let mut best_left = 0;
            let mut next_start = i64::from(self.h);
            for s in &spans {
                let end = s.doc_end();
                if s.doc <= d && d < end {
                    if end - d > best_left {
                        best = Some(s);
                        best_left = end - d;
                    }
                } else if s.doc > d {
                    next_start = next_start.min(s.doc - y2);
                }
            }
            if let Some(s) = best {
                let h = best_left.min(i64::from(self.h - r)) as u32;
                bands.push(Band { img: s.img, place: PlaceId::NEW, src: s.src + (d - s.doc) as u32, dst: r, h });
                r += h;
            } else {
                let end = next_start as u32;
                gaps.push(Run { row: r, h: end - r });
                r = end;
            }
        }
        Plan { bands: keep_places(&self.bands, bands), runs: gaps }
    }

    /// Rows wanted above and below a screen of `h` rows: a pane and a half the way of the last scroll, a pane the other
    /// way.
    fn reach(&self) -> (i64, i64) {
        let h = i64::from(self.h);
        if self.down { (h, h + h / 2) } else { (h + h / 2, h) }
    }

    /// The window around the screen when the largest offset is `max_y`.
    pub fn window(&self, max_y: i64, strip: u32) -> Window {
        let h = i64::from(self.h);
        let (above, below) = self.reach();
        Window { lo: (self.y - above).max(i64::from(self.pin)), hi: (self.y + h + below).min(max_y + h), strip }
    }

    /// The document rows nearest the screen that no image holds, at most a strip of them, the way of the last scroll
    /// first.
    pub fn missing(&self, w: Window) -> Option<Missing> {
        if self.down {
            self.missing_below(w).or_else(|| self.missing_above(w))
        } else {
            self.missing_above(w).or_else(|| self.missing_below(w))
        }
    }

    fn missing_below(&self, w: Window) -> Option<Missing> {
        let spans = self.spans(NO_OFFSET);
        let mut at = self.y + i64::from(self.h);
        while at < w.hi {
            let mut end = at;
            let mut next = i64::MAX;
            for s in &spans {
                if s.doc <= at {
                    end = end.max(s.doc_end());
                } else {
                    next = next.min(s.doc);
                }
            }
            if end > at {
                at = end;
                continue;
            }
            // The strip runs past the window's edge, so a scroll that goes on asks for one now and then, not every
            // tick; never past the document's end, which hi is when the document ends inside the window.
            let last = if w.hi < self.y + 2 * i64::from(self.h) { w.hi } else { i64::MAX };
            let stop = (at + i64::from(w.strip)).min(next).min(last);
            return Some(Missing { doc: at, rows: (stop - at) as u32 });
        }
        None
    }

    fn missing_above(&self, w: Window) -> Option<Missing> {
        let mut spans = self.spans(NO_OFFSET);
        // The first rows of the document lie under the sprite at offset 0: only a strip taken there has them.
        spans.extend(self.spans(0));
        let mut at = self.y + i64::from(self.top());
        while at > w.lo {
            let mut start = at;
            let mut prev = i64::from(self.pin);
            for s in &spans {
                let end = s.doc_end();
                if end >= at {
                    start = start.min(s.doc);
                } else {
                    prev = prev.max(end);
                }
            }
            if start < at {
                at = start;
                continue;
            }
            let stop = (at - i64::from(w.strip)).max(prev);
            return Some(Missing { doc: stop, rows: (at - stop) as u32 });
        }
        None
    }

    /// How far the nearest document row of an image is from the screen, in thousandths of how far the window reaches
    /// that way: 0 when they meet, 1000 and up outside the window.
    fn distance(&self, img: &Img) -> i64 {
        let (up, down) = self.reach();
        let mut best = i64::MAX;
        for s in &img.segs {
            let above = (self.y - s.doc_end()) * 1000 / up.max(1);
            let below = (s.doc - (self.y + i64::from(self.h))) * 1000 / down.max(1);
            best = best.min(above.max(below).max(0));
        }
        best
    }

    /// Whether `rows` more rows fit `budget` bytes once the images outside the window are gone.
    pub fn room(&self, w: Window, rows: u32, budget: u64) -> bool {
        let mut total = u64::from(rows);
        for img in &self.imgs {
            if self.shows(img.id) || img.segs.iter().any(|s| s.doc < w.hi && w.lo < s.doc_end()) {
                total += u64::from(img.h);
            }
        }
        total * u64::from(self.w) * 4 <= budget
    }

    /// A snapshot of the whole pane at the screen's offset, as row hashes: the bands of the rows that hash as the
    /// screen shows them (Same), and the runs that changed. With nothing valid, everything changed.
    pub fn plan_diff(&self, hashes: &[u64], masked: &[u64]) -> Plan {
        let h = hashes.len() as u32;
        if !self.valid || h != self.h || self.front.len() != hashes.len() || masked.len() != hashes.len() {
            return Plan { bands: Vec::new(), runs: vec![Run { row: 0, h }] };
        }
        let changed = |r: u32| self.row_hash(hashes, masked, r) != self.front[r as usize];
        let mut runs: Vec<Run> = Vec::new();
        let mut r = 0;
        while r < h {
            if !changed(r) {
                r += 1;
                continue;
            }
            let start = r;
            while r < h && changed(r) {
                r += 1;
            }
            match runs.last_mut() {
                Some(last) if start - last.end() < JOIN_ROWS => last.h = r - last.row,
                _ => runs.push(Run { row: start, h: r - start }),
            }
        }
        Plan { bands: self.clip_out(&runs), runs }
    }

    /// plan_diff for the pane rows `film` of an animated image, whose every frame changes others. When its rows would
    /// come from more than FILM_BANDS images they all come new: each of those images takes the terminal the room of a
    /// frame.
    pub fn plan_film(&self, hashes: &[u64], masked: &[u64], film: Run) -> Plan {
        let plan = self.plan_diff(hashes, masked);
        if plan.runs.is_empty() {
            return plan;
        }
        let old = plan.bands.iter().filter(|band| band.dst < film.end() && film.row < band.end()).count();
        if plan.runs.len() + old <= FILM_BANDS {
            return plan;
        }
        Plan { bands: self.clip_out(&[film]), runs: vec![film] }
    }

    /// Pane row `r`'s hash as the front keeps it: masked in the sprite's rows.
    pub fn row_hash(&self, hashes: &[u64], masked: &[u64], r: u32) -> u64 {
        if self.masked_row(r) { masked[r as usize] } else { hashes[r as usize] }
    }

    /// The current bands without the rows of `runs`, cut where a run crosses them.
    pub fn clip_out(&self, runs: &[Run]) -> Vec<Band> {
        keep_places(&self.bands, clip_bands(&self.bands, runs))
    }

    /// Adds an uploaded image: `segs` say which document rows its rows hold, `hashes` and `masked` hash its rows.
    pub fn add_image(&mut self, id: ImageId, h: u32, segs: Vec<Seg>, hashes: Vec<u64>, masked: Vec<u64>) {
        self.seq += 1;
        self.imgs.push(Img { id, h, segs, hashes, masked, cacheable: true, used: self.seq });
    }

    /// Makes `next` the screen at offset `y2`: new bands get placement ids, the commands that turn the old screen into
    /// the new one come out in order (unplace, place, free), the front hashes follow, and images past `budget` bytes
    /// that no band shows are freed, the farthest from the screen first, as are images that are neither shown nor
    /// cacheable.
    pub fn commit(&mut self, mut next: Vec<Band>, y2: i64, budget: u64) -> Vec<Cmd> {
        sort_bands(&mut next);
        let mut cmds: Vec<Cmd> = self.orphans.drain(..).map(|img| Cmd::Free { img }).collect();
        for old in &self.bands {
            if !next.iter().any(|n| n.place == old.place && n.img == old.img) {
                cmds.push(Cmd::Unplace { img: old.img, place: old.place });
            }
        }
        for band in &mut next {
            if band.place != PlaceId::NEW {
                continue;
            }
            band.place = PlaceId(self.next_place);
            self.next_place = if self.next_place >= LAST_ID { 1 } else { self.next_place + 1 };
            cmds.push(Cmd::Place { band: *band });
        }
        self.seq += 1;
        let mut front = std::mem::take(&mut self.front);
        front.clear();
        front.resize(self.h as usize, 0);
        for band in &next {
            let Some(i) = self.imgs.iter().position(|img| img.id == band.img) else { continue };
            self.imgs[i].used = self.seq;
            let img = &self.imgs[i];
            for k in 0..band.h {
                let src = (band.src + k) as usize;
                let dst = band.dst + k;
                if src < img.hashes.len() && (dst as usize) < front.len() {
                    front[dst as usize] = if self.masked_row(dst) { img.masked[src] } else { img.hashes[src] };
                }
            }
        }
        self.front = front;
        self.bands = next;
        self.y = y2;
        self.valid = true;
        self.evict(budget, &mut cmds);
        cmds
    }

    /// After a diff frame the rows on screen are what the page shows: an image a change made stale is good again for
    /// the rows of it that the screen shows, and holds no others.
    pub fn keep_shown(&mut self) {
        let top = self.top();
        for img in self.imgs.iter_mut().filter(|img| !img.cacheable) {
            let segs: Vec<Seg> = self
                .bands
                .iter()
                .filter(|band| band.img == img.id)
                .map(|band| Seg {
                    row: band.src,
                    h: band.h,
                    doc: self.y + i64::from(band.dst),
                    pinned: top.saturating_sub(band.dst).min(band.h),
                    y: self.y,
                })
                .collect();
            if segs.is_empty() {
                continue;
            }
            img.segs = segs;
            img.cacheable = true;
        }
    }

    /// Frees images no band shows: those that are not cacheable at once, the rest when over the budget, the farthest
    /// from the screen first and of two as far the least recently used.
    pub fn evict(&mut self, budget: u64, cmds: &mut Vec<Cmd>) {
        while let Some(i) = self.victim(budget) {
            cmds.push(Cmd::Free { img: self.imgs.remove(i).id });
        }
    }

    /// The image `evict` frees next.
    fn victim(&self, budget: u64) -> Option<usize> {
        let over = self.bytes() > budget;
        let mut victim = None;
        let mut oldest = u64::MAX;
        let mut farthest = -1;
        for (i, img) in self.imgs.iter().enumerate() {
            if self.shows(img.id) {
                continue;
            }
            if !img.cacheable {
                return Some(i);
            }
            if !over {
                continue;
            }
            let away = self.distance(img);
            if away > farthest || away == farthest && img.used < oldest {
                farthest = away;
                oldest = img.used;
                victim = Some(i);
            }
        }
        victim
    }

    pub fn shows(&self, img: ImageId) -> bool {
        self.bands.iter().any(|band| band.img == img)
    }
}

/// Bands of `next` equal to one of `old` (same image and rows) keep its placement.
pub fn keep_places(old: &[Band], next: Vec<Band>) -> Vec<Band> {
    let kept = |n: Band| {
        old.iter()
            .rev()
            .find(|o| o.img == n.img && o.src == n.src && o.dst == n.dst && o.h == n.h)
            .copied()
            .unwrap_or(n)
    };
    next.into_iter().map(kept).collect()
}

/// `bands` without the rows of `runs`, cut where a run crosses them.
pub fn clip_bands(bands: &[Band], runs: &[Run]) -> Vec<Band> {
    let mut out = Vec::new();
    for band in bands {
        let mut pieces = vec![*band];
        for run in runs {
            let mut next = Vec::with_capacity(pieces.len() + 1);
            for p in pieces {
                if run.end() <= p.dst || run.row >= p.end() {
                    next.push(p);
                    continue;
                }
                if run.row > p.dst {
                    next.push(Band { place: PlaceId::NEW, h: run.row - p.dst, ..p });
                }
                if run.end() < p.end() {
                    let cut = run.end() - p.dst;
                    next.push(Band {
                        place: PlaceId::NEW,
                        src: p.src + cut,
                        dst: run.end(),
                        h: p.end() - run.end(),
                        ..p
                    });
                }
            }
            pieces = next;
        }
        out.append(&mut pieces);
    }
    out
}

/// Runs sorted by row, with overlapping and touching ones joined.
pub fn merge_runs(mut runs: Vec<Run>) -> Vec<Run> {
    runs.sort_by_key(|run| run.row);
    let mut out: Vec<Run> = Vec::with_capacity(runs.len());
    for run in runs {
        match out.last_mut() {
            Some(last) if run.row <= last.end() => last.h = last.end().max(run.end()) - last.row,
            _ => out.push(run),
        }
    }
    out
}

/// When `bands` (sorted by row) and `gaps` would make more than `most` bands, the rows of the run of consecutive bands
/// below `pin` with the fewest rows whose new snapshot brings the count down to `keep`; else none.
pub fn compact_run(bands: &[Band], gaps: usize, pin: u32, most: usize, keep: usize) -> Option<Run> {
    if bands.len() + gaps <= most {
        return None;
    }
    let joined = bands.len() + gaps - keep + 1;
    let mut best: Option<Run> = None;
    for neighbours in bands.windows(joined) {
        let (first, last) = (neighbours[0], neighbours[joined - 1]);
        let run = Run { row: first.dst, h: last.end() - first.dst };
        if first.dst >= pin && best.is_none_or(|best| run.h < best.h) {
            best = Some(run);
        }
    }
    best
}

/// The bands of an image made of `runs` stacked in order from its row 0.
pub fn run_bands(img: ImageId, runs: &[Run]) -> Vec<Band> {
    let mut src = 0;
    runs.iter()
        .map(|run| {
            let band = Band { img, place: PlaceId::NEW, src, dst: run.row, h: run.h };
            src += run.h;
            band
        })
        .collect()
}

/// The segments of an image made of pane rows `runs` of a snapshot taken at offset `y` with `pin` pinned rows.
pub fn run_segs(runs: &[Run], y: i64, pin: u32) -> Vec<Seg> {
    let mut row = 0;
    runs.iter()
        .map(|run| {
            let pinned = pin.saturating_sub(run.row).min(run.h);
            let seg = Seg { row, h: run.h, doc: y + i64::from(run.row), pinned, y };
            row += run.h;
            seg
        })
        .collect()
}

/// Sorted by pane row.
pub fn sort_bands(bands: &mut [Band]) {
    bands.sort_by_key(|band| band.dst);
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOMY: u64 = 1_000_000;

    fn test_bands(h: u32, pin: u32) -> Bands {
        Bands { w: 4, h, pin, ..Bands::default() }
    }

    fn freed(cmd: Cmd) -> Option<ImageId> {
        match cmd {
            Cmd::Free { img } => Some(img),
            _ => None,
        }
    }

    fn hashes_of(from: u64, n: u64) -> Vec<u64> {
        (from..from + n).collect()
    }

    fn run(row: u32, h: u32) -> Run {
        Run { row, h }
    }

    fn new_band(img: ImageId, src: u32, dst: u32, h: u32) -> Band {
        Band { img, place: PlaceId::NEW, src, dst, h }
    }

    fn missing(doc: i64, rows: u32) -> Option<Missing> {
        Some(Missing { doc, rows })
    }

    /// Adds an image of `runs` of a snapshot at offset `y` with `pin` pinned rows, whose rows hash to `hash` and on.
    fn add(b: &mut Bands, runs: &[Run], y: i64, pin: u32, hash: u64) -> ImageId {
        let h: u32 = runs.iter().map(|r| r.h).sum();
        let id = b.new_image_id();
        let hashes = hashes_of(hash, h.into());
        b.add_image(id, h, run_segs(runs, y, pin), hashes.clone(), hashes);
        id
    }

    #[test]
    fn a_whole_first_frame_then_a_scroll_moves_it_and_leaves_a_strip_at_the_bottom() {
        let mut b = test_bands(100, 10);
        // The first frame at offset 0: everything changed.
        let first = b.plan_diff(&hashes_of(1000, 100), &hashes_of(1000, 100));
        assert!(first.bands.is_empty());
        assert_eq!(first.runs, [run(0, 100)]);
        let id = add(&mut b, &first.runs, 0, 10, 1000);
        let cmds = b.commit(run_bands(id, &first.runs), 0, ROOMY);
        assert_eq!(cmds.len(), 1);
        assert_eq!(b.bands.len(), 1);
        // Scroll by 20: the header stays, rows 30.. of the image move up to 10.., and 20 rows at the bottom are new.
        let plan = b.plan_scroll(20);
        assert_eq!(plan.runs, [run(80, 20)]);
        assert_eq!(plan.bands, [new_band(id, 0, 0, 10), new_band(id, 30, 10, 70)]);
        let strip = add(&mut b, &plan.runs, 20, 10, 5000);
        let plan = b.plan_scroll(20);
        assert!(plan.runs.is_empty());
        assert_eq!(plan.bands.len(), 3);
        assert_eq!(plan.bands[2], new_band(strip, 0, 80, 20));
        let cmds = b.commit(plan.bands, 20, ROOMY);
        // The old whole band goes, three come.
        assert_eq!(cmds.len(), 4);
        assert_eq!(b.front[0], 1000);
        assert_eq!(b.front[10], 1030);
        assert_eq!(b.front[80], 5000);
        // Back up by 20: every row is in an image already.
        let back = b.plan_scroll(0);
        assert!(back.runs.is_empty());
        assert_eq!(back.bands.len(), 2);
        assert_eq!(back.bands[1], new_band(id, 10, 10, 90));
    }

    #[test]
    fn a_diff_keeps_the_rows_that_hash_the_same_and_joins_close_changes() {
        let mut b = test_bands(100, 0);
        let id = add(&mut b, &[run(0, 100)], 0, 0, 0);
        b.commit(vec![new_band(id, 0, 0, 100)], 0, ROOMY);
        let mut now = hashes_of(0, 100);
        now[40] = 7;
        now[45] = 7;
        now[90] = 7;
        let plan = b.plan_diff(&now, &now);
        assert_eq!(plan.runs, [run(40, 6), run(90, 1)]);
        assert_eq!(plan.bands, [new_band(id, 0, 0, 40), new_band(id, 46, 46, 44), new_band(id, 91, 91, 9)]);
        // The same hashes: nothing changed.
        let same = b.plan_diff(&hashes_of(0, 100), &hashes_of(0, 100));
        assert!(same.runs.is_empty());
        assert_eq!(same.bands.len(), 1);
        assert_ne!(same.bands[0].place, PlaceId::NEW);
    }

    #[test]
    fn an_animated_image_that_would_need_many_bands_comes_whole_without_the_rows_around_it() {
        let mut b = test_bands(100, 0);
        let id = add(&mut b, &[run(0, 100)], 0, 0, 0);
        b.commit(vec![new_band(id, 0, 0, 100)], 0, ROOMY);
        let film = run(20, 60);
        let mut now = hashes_of(0, 100);
        now[30] = 7;
        assert_eq!(b.plan_film(&now, &now, film).runs, [run(30, 1)]);
        now[60] = 7;
        let plan = b.plan_film(&now, &now, film);
        assert_eq!(plan.runs, [film]);
        assert_eq!(plan.bands, [new_band(id, 0, 0, 20), new_band(id, 80, 80, 20)]);
        // The same hashes: nothing goes up.
        assert!(b.plan_film(&hashes_of(0, 100), &hashes_of(0, 100), film).runs.is_empty());
    }

    #[test]
    fn images_no_band_shows_go_when_over_the_budget_and_at_once_when_the_page_changed() {
        let mut b = test_bands(10, 0);
        let a = add(&mut b, &[run(0, 10)], 0, 0, 0);
        b.commit(vec![new_band(a, 0, 0, 10)], 0, ROOMY);
        let c = add(&mut b, &[run(0, 10)], 100, 0, 100);
        // Over a budget of one image: a, which no band shows any more, goes.
        let cmds = b.commit(vec![new_band(c, 0, 0, 10)], 100, 160);
        assert_eq!(b.imgs.len(), 1);
        assert_eq!(cmds.len(), 3);
        assert_eq!(freed(cmds[2]), Some(a));
        // Room for both: the old one stays, until the page changes.
        let d = add(&mut b, &[run(0, 10)], 200, 0, 200);
        b.commit(vec![new_band(d, 0, 0, 10)], 200, ROOMY);
        assert_eq!(b.imgs.len(), 2);
        b.invalidate();
        let cmds = b.commit(b.bands.clone(), 200, ROOMY);
        assert_eq!(b.imgs.len(), 1);
        assert_eq!(cmds, [Cmd::Free { img: c }]);
    }

    #[test]
    fn rows_under_a_floating_sprite_are_filled_from_clean_rows_and_hashed_without_it() {
        // No header; a sprite over rows [2, 6).
        let mut b = Bands { mask_top: 2, over: 6, ..test_bands(20, 0) };
        let id = b.new_image_id();
        let runs = [run(0, 20)];
        b.add_image(id, 20, run_segs(&runs, 0, b.over), hashes_of(100, 20), hashes_of(500, 20));
        b.commit(run_bands(id, &runs), 0, ROOMY);
        assert_eq!(b.front[1], 101);
        assert_eq!(b.front[2], 502);
        assert_eq!(b.front[6], 106);
        // Scroll by 4: rows [0, 6) of the snapshot held the sprite, so rows 0..2 of the pane have nothing to come from;
        // rows 2.. come from image rows 6.. (document rows 6..).
        let plan = b.plan_scroll(4);
        assert_eq!(plan.runs, [run(0, 2), run(16, 4)]);
        assert_eq!(plan.bands, [new_band(id, 6, 2, 14)]);
        // A snapshot whose sprite rows differ only under the sprite is the same.
        b.commit(plan.bands, 4, ROOMY);
        let mut whole = hashes_of(1000, 20);
        let mut masked = hashes_of(1000, 20);
        for r in 2..6 {
            whole[r] = 9;
            masked[r] = 500 + r as u64 + 4;
        }
        for (r, hash) in whole.iter_mut().enumerate().take(16).skip(6) {
            *hash = 100 + r as u64 + 4;
        }
        assert_eq!(b.plan_diff(&whole, &masked).runs, [run(0, 2), run(16, 4)]);
    }

    #[test]
    fn too_many_thin_bands_the_thinnest_neighbours_are_snapshot_again_as_one() {
        let one = ImageId(1);
        let bands: Vec<Band> = (0..30).map(|i| new_band(one, 0, i * 10, 10)).collect();
        // Rows 0..10 are pinned; 30 bands and a gap make 31; keeping 12 snapshots 20 neighbours again.
        assert_eq!(compact_run(&bands, 1, 10, MAX_BANDS, 12), Some(run(10, 200)));
        assert_eq!(compact_run(&[new_band(one, 0, 0, 10)], 1, 0, MAX_BANDS, 12), None);
        let merged = merge_runs(vec![run(50, 10), run(0, 10), run(55, 20), run(10, 5)]);
        assert_eq!(merged, [run(0, 15), run(50, 25)]);
        let clipped = clip_bands(&[Band { place: PlaceId(3), ..new_band(one, 0, 0, 100) }], &[run(40, 10)]);
        assert_eq!(clipped, [new_band(one, 0, 0, 40), new_band(one, 50, 50, 50)]);
    }

    /// Adds a strip of document rows, taken with the pane's row 20 on its first row.
    fn take_rows(b: &mut Bands, m: Missing) {
        add(b, &[run(20, m.rows)], m.doc - 20, 10, 9);
    }

    #[test]
    fn strips_ahead_the_side_of_the_last_scroll_first_up_to_the_window_and_the_documents_ends() {
        let mut b = test_bands(100, 10);
        let id = add(&mut b, &[run(0, 100)], 500, 10, 0);
        b.commit(vec![new_band(id, 0, 0, 100)], 500, ROOMY);
        let down = b.window(10000, 40);
        assert_eq!(down, Window { lo: 400, hi: 750, strip: 40 });
        let mut seen = Vec::new();
        while let Some(m) = b.missing(down) {
            seen.push((m.doc, m.rows));
            take_rows(&mut b, m);
        }
        assert_eq!(seen, [(600, 40), (640, 40), (680, 40), (720, 40), (470, 40), (430, 40), (390, 40)]);
        // A tick then needs no snapshot, either way.
        assert!(b.plan_scroll(540).runs.is_empty());
        assert!(b.plan_scroll(420).runs.is_empty());
        // One tick on, the strip that ran past the window still covers it.
        b.y = 510;
        assert_eq!(b.missing(b.window(10000, 40)), None);
        b.y = 511;
        assert_eq!(b.missing(b.window(10000, 40)), missing(760, 40));
        // The document's ends stop it.
        b.y = 500;
        assert_eq!(b.window(560, 40), Window { lo: 400, hi: 660, strip: 40 });
        let mut c = test_bands(100, 10);
        let id = add(&mut c, &[run(0, 100)], 30, 10, 0);
        c.commit(vec![new_band(id, 0, 0, 100)], 30, ROOMY);
        c.down = false;
        let up = c.window(45, 40);
        assert_eq!(c.missing(up), missing(10, 30));
        take_rows(&mut c, Missing { doc: 10, rows: 30 });
        assert_eq!(c.missing(up), missing(130, 15));
        // Room: the images in the window and the new rows, four bytes a pixel, four pixels a row.
        assert!(c.room(up, 15, 145 * 16));
        assert!(!c.room(up, 16, 145 * 16));
    }

    #[test]
    fn the_documents_first_rows_under_a_sprite_come_from_a_strip_taken_at_offset_0() {
        let mut b = Bands { mask_top: 2, over: 6, ..test_bands(100, 0) };
        let id = add(&mut b, &[run(0, 100)], 50, 6, 0);
        b.commit(vec![new_band(id, 0, 0, 100)], 50, ROOMY);
        b.down = false;
        let up = b.window(1000, 60);
        assert_eq!(b.missing(up), missing(0, 56));
        add(&mut b, &[run(0, 56)], 0, 6, 0);
        assert_eq!(b.missing(up), missing(150, 60));
        assert!(b.plan_scroll(0).runs.is_empty());
        // At any other offset the rows the sprite was drawn on are no document rows.
        assert_eq!(b.plan_scroll(4).runs, [run(0, 2)]);
    }

    #[test]
    fn a_strip_just_taken_is_never_the_one_freed_what_lies_outside_the_window_goes_first() {
        let mut b = test_bands(100, 0);
        let id = add(&mut b, &[run(0, 100)], 0, 0, 0);
        b.commit(vec![new_band(id, 0, 0, 100)], 0, ROOMY);
        // Four panes of four-pixel rows.
        let budget = 400 * 16;
        let mut taken = 0;
        for step in 0..120 {
            let y = if step < 60 { step } else { 120 - step } * 20;
            b.down = step <= 60;
            let plan = b.plan_scroll(y);
            assert!(plan.runs.is_empty());
            b.commit(plan.bands, y, budget);
            let w = b.window(5000, 30);
            while let Some(m) = b.missing(w) {
                if !b.room(w, m.rows, budget) {
                    break;
                }
                let img = add(&mut b, &[run(0, m.rows)], m.doc, 0, 9);
                let mut cmds = Vec::new();
                b.evict(budget, &mut cmds);
                assert!(cmds.iter().all(|cmd| freed(*cmd) != Some(img)));
                taken += 1;
            }
            assert!(b.bytes() <= budget);
        }
        // 1200 rows down and the window past them, then the rows above that were freed on the way: no strip twice a way.
        assert!(taken < 90);
    }

    #[test]
    fn after_a_diff_an_image_the_page_changed_under_keeps_the_rows_the_screen_shows() {
        let mut b = test_bands(100, 10);
        let id = add(&mut b, &[run(0, 100)], 200, 10, 0);
        b.commit(vec![new_band(id, 0, 0, 100)], 200, ROOMY);
        b.invalidate();
        let mut now = hashes_of(0, 100);
        now[40..60].fill(7);
        let plan = b.plan_diff(&now, &now);
        let patch = add(&mut b, &plan.runs, 200, 10, 7);
        let mut next = plan.bands;
        next.extend(run_bands(patch, &plan.runs));
        b.commit(next, 200, ROOMY);
        b.keep_shown();
        let plan = b.plan_scroll(230);
        assert_eq!(plan.runs, [run(70, 30)]);
        b.commit(plan.bands, 230, ROOMY);
        // Back up: the rows that left the screen are still there, and the stale ones under the patch are not used.
        let back = b.plan_scroll(200);
        assert!(back.runs.is_empty());
        for band in back.bands {
            assert_eq!(band.img, if (40..60).contains(&band.dst) { patch } else { id });
        }
    }

    #[test]
    fn rows_that_changed_off_the_screen_are_forgotten_the_rest_of_their_image_still_counts() {
        let mut b = test_bands(100, 0);
        let id = add(&mut b, &[run(0, 100)], 0, 0, 1000);
        b.commit(run_bands(id, &[run(0, 100)]), 0, ROOMY);
        let below = add(&mut b, &[run(0, 100)], 100, 0, 2000);
        b.commit(run_bands(below, &[run(0, 100)]), 100, ROOMY);
        b.forget_docs(40, 50);
        assert!(b.imgs[0].cacheable);
        // Back at offset 0 only the ten rows are missing.
        assert_eq!(b.plan_scroll(0).runs, [run(40, 10)]);
        // Nothing left of it.
        b.forget_docs(0, 100);
        assert!(!b.imgs[0].cacheable);
        // No rows, no change.
        b.forget_docs(5, 5);
    }
}
