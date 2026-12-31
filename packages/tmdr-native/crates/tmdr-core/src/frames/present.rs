//! The presenter, flat mode: every frame is one whole image at the top left, then the previous image is deleted,
//! then an `a=q` query whose OK is the ack. Until the ack arrives no next frame is sent, so a slow terminal drops
//! frames instead of queueing them. Bands (packages/tmdr-native/DESIGN.md 6.2) are in
//! bands.rs and frame.rs, which write through `band_frame` below.
//!
//! A frame that goes by shared memory or a temp file leaves an object the terminal removes once it reads it. The
//! presenter removes it too: the object of an unacknowledged frame when the next frame replaces it, the object of an
//! acknowledged frame when the next ack comes (the terminal has read it by then), and both on the way out. The crash
//! handler knows them as well (plat_crash_owned). Removing an object the terminal already removed does nothing.
//!
//! An ack that does not come in time sends the frame once more, since tmux drops what passes through while it redraws
//! a pane. A second miss sends nothing until the page changes, and each miss doubles the wait for the next ack, up to
//! ACK_TIMEOUT_MS << ACK_MAX_MISSES, so a slow link is not fed frames faster than it takes them.
//!
//! Inside tmux (`cells`) the terminal never sees a placement at a cursor, since tmux would neither move nor clip it
//! with the pane. Every graphics command goes through tmux's passthrough to the terminal outside, and the image is
//! shown with Kitty's Unicode placeholders: one image id for the whole run, transmitted with a virtual placement
//! (`a=T,U=1`) the size of the pane in cells, and a grid of U+10EEEE cells, written once per pane size, whose
//! foreground colour names the image. tmux keeps those cells as text and redraws them like any other. A later frame
//! only transmits new data under the same id: by the protocol that replaces the image and its virtual placement,
//! which the same command creates again, and the cells stay.

use std::fmt::Write as _;
use std::io::Write as _;

use flate2::Compression;
use flate2::write::ZlibEncoder;

use super::bands::Cmd;
use crate::sys::{OwnedSlot, Plat};
use crate::term::session::{b64, tmux_passthrough};
use crate::term::{ImageId, Medium};

pub const ACK_BASE: u32 = 5000;
pub const ACK_SPAN: u32 = 4000;
/// The ack of a frame inside tmux, which has no id of its own.
pub const TMUX_ACK: ImageId = ImageId(ACK_BASE + ACK_SPAN);
/// An ack that never comes stops holding frames after this long, doubled for each miss in a row.
pub const ACK_TIMEOUT_MS: f64 = 1500.0;
pub const ACK_MAX_MISSES: u32 = 3;
pub const DIRECT_CHUNK: usize = 4096;

/// A shared memory object (`shm`) or a temp file made for the terminal; an empty name is none.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Upload {
    pub name: String,
    pub shm: bool,
}

impl Upload {
    /// Makes the object known to the crash handler in `slot`.
    pub fn own(&self, plat: &dyn Plat, slot: OwnedSlot) {
        plat.crash_owned(slot, self.shm, &self.name);
    }

    /// Removes the object, if there is one, and empties its crash slot.
    pub fn remove(&mut self, plat: &dyn Plat, slot: OwnedSlot) {
        if self.name.is_empty() {
            return;
        }
        // The terminal may have removed it already.
        let _ = if self.shm { plat.shm_unlink(&self.name) } else { plat.unlink(&self.name) };
        self.name.clear();
        self.own(plat, slot);
    }
}

/// `w` x `h` RGBA pixels: the first `w * h * 4` bytes of `rgba`.
#[derive(Clone, Copy, Debug)]
pub struct Pixels<'a> {
    pub rgba: &'a [u8],
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Default)]
pub struct Presenter {
    pub rgba: Vec<u8>,
    /// The placeholders' image id, inside tmux: Unicode placeholders, every graphics command through the passthrough.
    pub cells: Option<ImageId>,
    /// The grid of placeholder cells written, in cells (0 before the first).
    pub grid_cols: u32,
    pub grid_rows: u32,
    /// The flat frame's image in the terminal.
    pub image: Option<ImageId>,
    /// The query whose reply is the ack of the last frame, until it comes.
    pub ack: Option<ImageId>,
    pub ack_since: f64,
    /// Acks missed in a row.
    pub misses: u32,
    /// The last frame's ack never came and the frame was not itself sent again: the terminal may not have the frame,
    /// so the next turn sends it once more.
    pub lost: bool,
    /// The frame in flight is a frame sent again.
    pub resent: bool,
    /// The object of the last frame sent, until its ack; the object of the last acknowledged frame.
    pub sent: Upload,
    pub taken: Upload,
    pub next_ack: u32,
    pub uploads: u64,
    pub frames: u64,
    pub last_ms: f64,
    /// The hash of each row of what the terminal shows, and its width; empty when unknown.
    pub front: Vec<u64>,
    pub front_w: u32,
}

/// The image drawn over the bands where something pinned floats over rows that scroll: device pixels [x0, x1) x
/// [y0, y1) of the pane, image `id` (none in the terminal without one), whose pixels hash to `hash`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sprite {
    pub id: Option<ImageId>,
    pub x0: u32,
    pub x1: u32,
    pub y0: u32,
    pub y1: u32,
    pub hash: u64,
}

impl Sprite {
    pub fn shown(&self) -> bool {
        self.x1 > self.x0 && self.y1 > self.y0
    }
}

/// One flat frame of the presenter's `rgba`: `w` x `h` pixels over a pane of `cols` x `rows` cells, which the
/// placeholders cover. `resend`: the frame is the last one again, after its ack did not come.
#[derive(Clone, Copy, Debug)]
pub struct FlatFrame {
    pub w: u32,
    pub h: u32,
    pub cols: u32,
    pub rows: u32,
    pub medium: Medium,
    pub resend: bool,
}

/// One frame of bands: the image `id` uploaded from `image` when there is an `id`, then `cmds`, each placement at its
/// pane row with cells `cell_w` x `cell_h` pixels. `resend`: the whole frame again, after the last one's ack did not
/// come.
#[derive(Clone, Copy, Debug)]
pub struct BandFrame<'a> {
    pub id: Option<ImageId>,
    /// The upload; its width is the placements' too.
    pub image: Pixels<'a>,
    pub cmds: &'a [Cmd],
    /// Placed above the bands in every frame, after an upload from `sprite_rgba` when `sprite_new`.
    pub sprite: Sprite,
    pub sprite_new: bool,
    pub sprite_rgba: &'a [u8],
    /// The sprite's image that goes.
    pub sprite_free: Option<ImageId>,
    pub cell_w: u32,
    pub cell_h: u32,
    pub medium: Medium,
    pub resend: bool,
}

/// The sprite's pixels with clear ones left of it and above it, so that the image begins at the corner of a cell, and
/// its size. WezTerm paints cell by cell: what an offset pushes into the next cell row goes under that row's bands.
fn from_whole_cell(sprite: Sprite, rgba: &[u8], cell_w: u32, cell_h: u32) -> (Vec<u8>, u32, u32) {
    let (left, above) = (sprite.x0 % cell_w, sprite.y0 % cell_h);
    let row_len = (sprite.x1 - sprite.x0) as usize * 4;
    let w = left + sprite.x1 - sprite.x0;
    let h = above + sprite.y1 - sprite.y0;
    let mut out = vec![0; w as usize * h as usize * 4];
    let rows = out.chunks_exact_mut(w as usize * 4).skip(above as usize);
    for (to, from) in rows.zip(rgba.chunks_exact(row_len)) {
        to[left as usize * 4..].copy_from_slice(from);
    }
    (out, w, h)
}

/// The hash of each row of a `w` x `h` RGBA image (shim/frame.c).
pub fn row_hashes(plat: &dyn Plat, rgba: &[u8], w: u32, h: u32) -> Vec<u64> {
    let mut out = vec![0; h as usize];
    plat.row_hashes(rgba, w, &mut out);
    out
}

/// Row hashes of a `w` x `h` RGBA image whole and without columns [x0, x1) (shim/frame.c).
pub fn split_hashes(plat: &dyn Plat, rgba: &[u8], w: u32, h: u32, x0: u32, x1: u32) -> (Vec<u64>, Vec<u64>) {
    let mut out = vec![0; h as usize];
    let mut masked = vec![0; h as usize];
    plat.row_hashes_split(rgba, w, x0, x1, &mut out, &mut masked);
    (out, masked)
}

/// The placeholder image id for a process: one of 240, so two previews in one tmux session rarely share one.
pub fn cell_image_id(pid: i32) -> ImageId {
    ImageId(16 + pid as u32 % 240)
}

/// What deletes the placeholder image and its data, through tmux, on the way out.
pub fn cells_reset(id: ImageId) -> String {
    tmux_passthrough(&format!("\x1b_Ga=d,d=I,i={id},q=2\x1b\\"))
}

/// Writes `ESC _G <body> ESC \`, wrapped in tmux's passthrough when `wrap`.
pub fn push_apc(out: &mut String, body: &str, wrap: bool) {
    let (start, end) = if wrap { ("\x1bPtmux;\x1b\x1b_G", "\x1b\x1b\\\x1b\\") } else { ("\x1b_G", "\x1b\\") };
    out.push_str(start);
    out.push_str(body);
    out.push_str(end);
}

/// The diacritics that number rows and columns of placeholder cells, in order (the Kitty graphics protocol's
/// rowcolumn-diacritics.txt): the n-th one means n.
#[rustfmt::skip]
pub const PLACEHOLDER_MARKS: [char; 297] = [
    '\u{0305}', '\u{030D}', '\u{030E}', '\u{0310}', '\u{0312}', '\u{033D}', '\u{033E}', '\u{033F}', '\u{0346}', '\u{034A}',
    '\u{034B}', '\u{034C}', '\u{0350}', '\u{0351}', '\u{0352}', '\u{0357}', '\u{035B}', '\u{0363}', '\u{0364}', '\u{0365}',
    '\u{0366}', '\u{0367}', '\u{0368}', '\u{0369}', '\u{036A}', '\u{036B}', '\u{036C}', '\u{036D}', '\u{036E}', '\u{036F}',
    '\u{0483}', '\u{0484}', '\u{0485}', '\u{0486}', '\u{0487}', '\u{0592}', '\u{0593}', '\u{0594}', '\u{0595}', '\u{0597}',
    '\u{0598}', '\u{0599}', '\u{059C}', '\u{059D}', '\u{059E}', '\u{059F}', '\u{05A0}', '\u{05A1}', '\u{05A8}', '\u{05A9}',
    '\u{05AB}', '\u{05AC}', '\u{05AF}', '\u{05C4}', '\u{0610}', '\u{0611}', '\u{0612}', '\u{0613}', '\u{0614}', '\u{0615}',
    '\u{0616}', '\u{0617}', '\u{0657}', '\u{0658}', '\u{0659}', '\u{065A}', '\u{065B}', '\u{065D}', '\u{065E}', '\u{06D6}',
    '\u{06D7}', '\u{06D8}', '\u{06D9}', '\u{06DA}', '\u{06DB}', '\u{06DC}', '\u{06DF}', '\u{06E0}', '\u{06E1}', '\u{06E2}',
    '\u{06E4}', '\u{06E7}', '\u{06E8}', '\u{06EB}', '\u{06EC}', '\u{0730}', '\u{0732}', '\u{0733}', '\u{0735}', '\u{0736}',
    '\u{073A}', '\u{073D}', '\u{073F}', '\u{0740}', '\u{0741}', '\u{0743}', '\u{0745}', '\u{0747}', '\u{0749}', '\u{074A}',
    '\u{07EB}', '\u{07EC}', '\u{07ED}', '\u{07EE}', '\u{07EF}', '\u{07F0}', '\u{07F1}', '\u{07F3}', '\u{0816}', '\u{0817}',
    '\u{0818}', '\u{0819}', '\u{081B}', '\u{081C}', '\u{081D}', '\u{081E}', '\u{081F}', '\u{0820}', '\u{0821}', '\u{0822}',
    '\u{0823}', '\u{0825}', '\u{0826}', '\u{0827}', '\u{0829}', '\u{082A}', '\u{082B}', '\u{082C}', '\u{082D}', '\u{0951}',
    '\u{0953}', '\u{0954}', '\u{0F82}', '\u{0F83}', '\u{0F86}', '\u{0F87}', '\u{135D}', '\u{135E}', '\u{135F}', '\u{17DD}',
    '\u{193A}', '\u{1A17}', '\u{1A75}', '\u{1A76}', '\u{1A77}', '\u{1A78}', '\u{1A79}', '\u{1A7A}', '\u{1A7B}', '\u{1A7C}',
    '\u{1B6B}', '\u{1B6D}', '\u{1B6E}', '\u{1B6F}', '\u{1B70}', '\u{1B71}', '\u{1B72}', '\u{1B73}', '\u{1CD0}', '\u{1CD1}',
    '\u{1CD2}', '\u{1CDA}', '\u{1CDB}', '\u{1CE0}', '\u{1DC0}', '\u{1DC1}', '\u{1DC3}', '\u{1DC4}', '\u{1DC5}', '\u{1DC6}',
    '\u{1DC7}', '\u{1DC8}', '\u{1DC9}', '\u{1DCB}', '\u{1DCC}', '\u{1DD1}', '\u{1DD2}', '\u{1DD3}', '\u{1DD4}', '\u{1DD5}',
    '\u{1DD6}', '\u{1DD7}', '\u{1DD8}', '\u{1DD9}', '\u{1DDA}', '\u{1DDB}', '\u{1DDC}', '\u{1DDD}', '\u{1DDE}', '\u{1DDF}',
    '\u{1DE0}', '\u{1DE1}', '\u{1DE2}', '\u{1DE3}', '\u{1DE4}', '\u{1DE5}', '\u{1DE6}', '\u{1DFE}', '\u{20D0}', '\u{20D1}',
    '\u{20D4}', '\u{20D5}', '\u{20D6}', '\u{20D7}', '\u{20DB}', '\u{20DC}', '\u{20E1}', '\u{20E7}', '\u{20E9}', '\u{20F0}',
    '\u{2CEF}', '\u{2CF0}', '\u{2CF1}', '\u{2DE0}', '\u{2DE1}', '\u{2DE2}', '\u{2DE3}', '\u{2DE4}', '\u{2DE5}', '\u{2DE6}',
    '\u{2DE7}', '\u{2DE8}', '\u{2DE9}', '\u{2DEA}', '\u{2DEB}', '\u{2DEC}', '\u{2DED}', '\u{2DEE}', '\u{2DEF}', '\u{2DF0}',
    '\u{2DF1}', '\u{2DF2}', '\u{2DF3}', '\u{2DF4}', '\u{2DF5}', '\u{2DF6}', '\u{2DF7}', '\u{2DF8}', '\u{2DF9}', '\u{2DFA}',
    '\u{2DFB}', '\u{2DFC}', '\u{2DFD}', '\u{2DFE}', '\u{2DFF}', '\u{A66F}', '\u{A67C}', '\u{A67D}', '\u{A6F0}', '\u{A6F1}',
    '\u{A8E0}', '\u{A8E1}', '\u{A8E2}', '\u{A8E3}', '\u{A8E4}', '\u{A8E5}', '\u{A8E6}', '\u{A8E7}', '\u{A8E8}', '\u{A8E9}',
    '\u{A8EA}', '\u{A8EB}', '\u{A8EC}', '\u{A8ED}', '\u{A8EE}', '\u{A8EF}', '\u{A8F0}', '\u{A8F1}', '\u{AAB0}', '\u{AAB2}',
    '\u{AAB3}', '\u{AAB7}', '\u{AAB8}', '\u{AABE}', '\u{AABF}', '\u{AAC1}', '\u{FE20}', '\u{FE21}', '\u{FE22}', '\u{FE23}',
    '\u{FE24}', '\u{FE25}', '\u{FE26}', '\u{10A0F}', '\u{10A38}', '\u{1D185}', '\u{1D186}', '\u{1D187}', '\u{1D188}', '\u{1D189}',
    '\u{1D1AA}', '\u{1D1AB}', '\u{1D1AC}', '\u{1D1AD}', '\u{1D242}', '\u{1D243}', '\u{1D244}',
];

pub const PLACEHOLDER: char = '\u{10EEEE}';

/// The placeholder cells of a `cols` x `rows` placement of image `id` (256-colour index), from the top left of the
/// pane. Each row starts with the row's diacritic and column 0, and the cells after it carry none: the terminal counts
/// the column up from the cell to the left. Rows past the last diacritic cannot be numbered and stay empty.
pub fn placeholder_grid(id: ImageId, cols: u32, rows: u32) -> String {
    let mut out = format!("\x1b[38;5;{id}m");
    let rest = PLACEHOLDER.to_string().repeat(cols.saturating_sub(1) as usize);
    for (r, mark) in PLACEHOLDER_MARKS.iter().enumerate().take(rows as usize) {
        let _ = write!(out, "\x1b[{};1H{PLACEHOLDER}{mark}{}{rest}", r + 1, PLACEHOLDER_MARKS[0]);
    }
    out.push_str("\x1b[39m");
    out
}

/// Deletes an image with its data and placements.
fn push_free(out: &mut String, img: ImageId) {
    let _ = write!(out, "\x1b_Ga=d,d=I,i={img},q=2\x1b\\");
}

/// `bytes` as zlib writes them at its fastest level.
fn deflate(bytes: &[u8]) -> Vec<u8> {
    let mut packed = ZlibEncoder::new(Vec::new(), Compression::fast());
    packed.write_all(bytes).and_then(|()| packed.finish()).expect("a Vec takes every write")
}

/// What frees the images `cmds` say to.
pub fn push_frees(out: &mut String, cmds: &[Cmd]) {
    for cmd in cmds {
        if let Cmd::Free { img } = cmd {
            push_free(out, *img);
        }
    }
}

impl Presenter {
    /// How long the frame in flight waits for its ack.
    pub fn ack_timeout(&self) -> f64 {
        ACK_TIMEOUT_MS * f64::from(1u32 << self.misses)
    }

    /// Waiting for the terminal to take the last frame.
    pub fn busy(&mut self, now: f64) -> bool {
        if self.ack.is_some() && now - self.ack_since > self.ack_timeout() {
            self.ack = None;
            if self.misses < ACK_MAX_MISSES {
                self.misses += 1;
            }
            self.lost = !self.resent;
            // The terminal may not have the frame: what it shows is unknown, so no snapshot counts as the same.
            self.front.clear();
            self.front_w = 0;
        }
        self.ack.is_some()
    }

    /// What the terminal shows is unknown: the next frame is sent whole, also when it is the same.
    pub fn forget_shown(&mut self) {
        self.lost = true;
        self.front.clear();
        self.front_w = 0;
    }

    /// A graphics reply: true when it was the ack of the last frame.
    pub fn acked(&mut self, plat: &dyn Plat, id: ImageId) -> bool {
        if self.ack != Some(id) {
            return false;
        }
        self.ack = None;
        self.misses = 0;
        self.taken.remove(plat, OwnedSlot::Taken);
        self.taken = std::mem::take(&mut self.sent);
        self.taken.own(plat, OwnedSlot::Taken);
        self.sent.own(plat, OwnedSlot::Sent);
        true
    }

    /// Removes every object the presenter made that may still be there, on the way out.
    pub fn release(&mut self, plat: &dyn Plat) {
        self.sent.remove(plat, OwnedSlot::Sent);
        self.taken.remove(plat, OwnedSlot::Taken);
    }

    /// Placeholders from now on, for the image `id` (16 to 255: tmux keeps a 256-colour index as it is, and turns
    /// indexes below 16 into the eight basic colours, which name no image).
    pub fn use_cells(&mut self, id: ImageId) {
        self.cells = Some(id);
        self.grid_cols = 0;
        self.grid_rows = 0;
    }

    /// The image is gone from the screen (resize, leave): the next frame starts from nothing.
    pub fn forget(&mut self) {
        self.front.clear();
        self.front_w = 0;
        self.image = None;
        self.ack = None;
        self.lost = false;
        self.grid_cols = 0;
        self.grid_rows = 0;
    }

    /// Hands `image` to the terminal under `head` by the medium chosen: a fresh shared memory object, a temp file,
    /// or inline zlib in 4096-byte chunks. Answers the object made, if any.
    pub fn transmit(
        &mut self,
        plat: &dyn Plat,
        image: Pixels<'_>,
        head: &str,
        medium: Medium,
        out: &mut String,
    ) -> Upload {
        let wrap = self.cells.is_some();
        let len = image.w as usize * image.h as usize * 4;
        let rgba = &image.rgba[..len];
        match medium {
            Medium::Shm => {
                let name = self.shm_name(plat);
                if plat.shm_put(&name, rgba).is_ok() {
                    push_apc(out, &format!("{head},t=s,S={len};{}", b64(name.as_bytes())), wrap);
                    return Upload { name, shm: true };
                }
            }
            Medium::File => {
                if let Ok(path) = plat.temp_put(rgba) {
                    push_apc(out, &format!("{head},t=t,S={len};{}", b64(path.as_bytes())), wrap);
                    return Upload { name: path, shm: false };
                }
            }
            Medium::Direct => {}
        }
        let text = b64(&deflate(rgba));
        let mut body = format!("{head},t=d,o=z,");
        let mut rest = text.as_str();
        loop {
            let (chunk, left) = rest.split_at(rest.len().min(DIRECT_CHUNK));
            let more = u8::from(!left.is_empty());
            let _ = write!(body, "m={more};{chunk}");
            push_apc(out, &body, wrap);
            if left.is_empty() {
                return Upload::default();
            }
            body.clear();
            rest = left;
        }
    }

    /// A name no other upload of this run has.
    pub fn shm_name(&mut self, plat: &dyn Plat) -> String {
        self.uploads += 1;
        format!("/tmdr-{}-{}", plat.pid(), self.uploads % 100_000)
    }

    /// Appends an `a=q` query, whose OK says the terminal took everything before it, and answers its id.
    pub fn ask_ack(&mut self, out: &mut String) -> ImageId {
        self.next_ack = (self.next_ack + 1) % ACK_SPAN;
        let id = ImageId(ACK_BASE + self.next_ack);
        push_apc(out, &format!("a=q,i={id},t=d,f=24,s=1,v=1;AAAA"), false);
        id
    }

    /// Ends a frame: the query whose answer is its ack, and the end of the synchronized update. Inside tmux that is a
    /// question tmux answers itself: it gives what the terminal outside answers to the pane that has the keys, where
    /// a shell or an editor reads it as typed.
    fn finish_frame(&mut self, now: f64, out: &mut String) {
        self.ack = if self.cells.is_some() {
            out.push_str("\x1b[5n");
            Some(TMUX_ACK)
        } else {
            Some(self.ask_ack(out))
        };
        self.ack_since = now;
        out.push_str("\x1b[?2026l");
        self.frames += 1;
    }

    /// Writes one frame into `out`, wrapped in synchronized output.
    pub fn frame(&mut self, plat: &dyn Plat, frame: FlatFrame, now: f64, out: &mut String) {
        let FlatFrame { w, h, cols, rows, medium, resend } = frame;
        // The frame in flight, if any, was never acknowledged: this one replaces it.
        self.sent.remove(plat, OwnedSlot::Sent);
        self.resent = resend;
        let flat = if self.image == Some(ImageId(1)) { ImageId(2) } else { ImageId(1) };
        let image = self.cells.unwrap_or(flat);
        out.push_str("\x1b[?2026h\x1b[H");
        let head = if self.cells.is_some() {
            format!("a=T,U=1,c={cols},r={rows},f=32,s={w},v={h},i={image},q=2")
        } else {
            format!("a=T,f=32,s={w},v={h},i={image},p=1,C=1,q=1")
        };
        let rgba = std::mem::take(&mut self.rgba);
        self.sent = self.transmit(plat, Pixels { rgba: &rgba, w, h }, &head, medium, out);
        self.sent.own(plat, OwnedSlot::Sent);
        self.rgba = rgba;
        if self.cells.is_some() {
            if cols != self.grid_cols || rows != self.grid_rows {
                out.push_str("\x1b[2J");
                out.push_str(&placeholder_grid(image, cols, rows));
                self.grid_cols = cols;
                self.grid_rows = rows;
            }
        } else if let Some(old) = self.image {
            push_free(out, old);
        }
        self.image = Some(image);
        self.finish_frame(now, out);
    }

    /// Writes one frame of bands into `out`. The flat frame's image, if any, goes. Answers the placements written.
    pub fn band_frame(&mut self, plat: &dyn Plat, frame: BandFrame<'_>, now: f64, out: &mut String) -> u64 {
        let BandFrame { id, image, cmds, sprite, medium, .. } = frame;
        self.sent.remove(plat, OwnedSlot::Sent);
        self.resent = frame.resend;
        out.push_str("\x1b[?2026h");
        if let Some(id) = id {
            let head = format!("a=t,f=32,s={},v={},i={id},q=1", image.w, image.h);
            self.sent = self.transmit(plat, image, &head, medium, out);
            self.sent.own(plat, OwnedSlot::Sent);
        }
        let cell_w = frame.cell_w.max(1);
        let cell_h = frame.cell_h.max(1);
        let mut places = 0;
        // The sprite goes before any band comes, as the old bands do (Bands::commit).
        if let Some(old) = frame.sprite_free {
            push_free(out, old);
        }
        if let Some(id) = sprite.id.filter(|_| !frame.sprite_new) {
            let _ = write!(out, "\x1b_Ga=d,d=i,i={id},p=1,q=2\x1b\\");
        }
        for cmd in cmds {
            match cmd {
                Cmd::Unplace { img, place } => {
                    let _ = write!(out, "\x1b_Ga=d,d=i,i={img},p={},q=2\x1b\\", place.0);
                }
                Cmd::Free { img } => push_free(out, *img),
                Cmd::Place { band } => {
                    let _ = write!(
                        out,
                        "\x1b[{};1H\x1b_Ga=p,i={},p={},x=0,y={},w={},h={},Y={},C=1,q=2\x1b\\",
                        band.dst / cell_h + 1,
                        band.img,
                        band.place.0,
                        band.src,
                        image.w,
                        band.h,
                        band.dst % cell_h,
                    );
                    places += 1;
                }
            }
        }
        if let Some(id) = sprite.id {
            if frame.sprite_new {
                let (rgba, w, h) = from_whole_cell(sprite, frame.sprite_rgba, cell_w, cell_h);
                let head = format!("a=t,f=32,s={w},v={h},i={id},q=1");
                self.transmit(plat, Pixels { rgba: &rgba, w, h }, &head, Medium::Direct, out);
            }
            let (row, col) = (sprite.y0 / cell_h + 1, sprite.x0 / cell_w + 1);
            let _ = write!(out, "\x1b[{row};{col}H\x1b_Ga=p,i={id},p=1,z=1,C=1,q=2\x1b\\");
            places += 1;
        }
        if let Some(old) = self.image.take() {
            push_free(out, old);
        }
        self.finish_frame(now, out);
        places
    }
}

#[cfg(test)]
mod tests {
    use std::io::Read as _;

    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;
    use flate2::read::ZlibDecoder;

    use super::super::bands::{Band, PlaceId};
    use super::*;
    use crate::sim_tests::any_plat;
    use crate::sys::fake::Fake;

    #[test]
    fn inside_tmux_no_frame_asks_the_terminal_outside_for_an_answer() {
        let plat = Fake::default();
        let mut p = Presenter { rgba: vec![7; 4 * 96 * 4], ..Presenter::default() };
        p.use_cells(ImageId(40));
        let frame = FlatFrame { w: 4, h: 96, cols: 2, rows: 6, medium: Medium::Shm, resend: false };
        let mut out = String::new();
        p.frame(&plat, frame, 0.0, &mut out);
        assert!(out.contains("a=T,U=1") && out.contains("q=2") && !out.contains("a=q"), "{out:?}");
        assert!(out.ends_with("\x1b[5n\x1b[?2026l"), "{out:?}");
        assert!(p.busy(1.0) && p.acked(&plat, TMUX_ACK) && !p.busy(1.0));
    }

    #[test]
    fn placeholder_cells() {
        assert_eq!(PLACEHOLDER_MARKS.len(), 297);
        assert_eq!(PLACEHOLDER_MARKS[0], '\u{0305}');
        assert_eq!(PLACEHOLDER_MARKS[1], '\u{030D}');
        assert_eq!(PLACEHOLDER_MARKS[296], '\u{1D244}');
        let grid = placeholder_grid(ImageId(42), 3, 2);
        assert_eq!(
            grid,
            "\x1b[38;5;42m\x1b[1;1H\u{10EEEE}\u{0305}\u{0305}\u{10EEEE}\u{10EEEE}\x1b[2;1H\u{10EEEE}\u{030D}\u{0305}\u{10EEEE}\u{10EEEE}\x1b[39m"
        );
        assert_eq!(cell_image_id(0), ImageId(16));
        assert_eq!(cell_image_id(239), ImageId(255));
        assert_eq!(cell_image_id(240), ImageId(16));
    }

    #[test]
    fn an_ack_that_does_not_come_the_frame_once_more_then_nothing_and_longer_waits() {
        let mut p = Presenter { ack: Some(ImageId(ACK_BASE + 1)), ..Presenter::default() };
        assert!(p.busy(ACK_TIMEOUT_MS));
        assert!(!p.busy(ACK_TIMEOUT_MS + 1.0));
        assert!(p.lost);
        assert_eq!(p.misses, 1);
        // The frame sent again waits twice as long, and its miss loses nothing more.
        p.lost = false;
        p.resent = true;
        p.ack = Some(ImageId(ACK_BASE + 2));
        p.ack_since = 2000.0;
        assert!(p.busy(2000.0 + 2.0 * ACK_TIMEOUT_MS));
        assert!(!p.busy(2001.0 + 2.0 * ACK_TIMEOUT_MS));
        assert!(!p.lost);
        assert_eq!(p.misses, 2);
        p.ack = Some(ImageId(ACK_BASE + 3));
        p.ack_since = 0.0;
        assert!(!p.busy(100000.0));
        p.ack = Some(ImageId(ACK_BASE + 4));
        assert!(!p.busy(100000.0));
        assert_eq!(p.misses, ACK_MAX_MISSES);
        assert_eq!(p.ack_timeout(), 8.0 * ACK_TIMEOUT_MS);
    }

    /// The pixels of an inline payload.
    fn inflate(payload: &str) -> Vec<u8> {
        let packed = STANDARD.decode(payload).expect("base64");
        let mut rgba = Vec::new();
        ZlibDecoder::new(&packed[..]).read_to_end(&mut rgba).expect("a whole zlib stream");
        rgba
    }

    /// The `m` keys and payloads of an inline upload under `head`.
    fn chunks<'a>(sent: &'a str, head: &str) -> Vec<(&'a str, &'a str)> {
        let first = sent.strip_prefix(&format!("\x1b_G{head},t=d,o=z,")).expect("the head first");
        let rest = first.strip_suffix("\x1b\\").expect("a whole command").split("\x1b\\\x1b_G");
        rest.map(|command| command.split_once(';').expect("a payload")).collect()
    }

    // The compressed bytes may change with the library that makes them. The pixels may not.
    #[test]
    fn an_inline_upload_unpacks_to_the_images_pixels() {
        const PACKED: &str = "eAEtw4cJgDAAALDi/z+53W7tPaWQQMpQhLyytrG1s3dwdHJ2cXVz9/D08vbx9fM3mgBmoiZZ";
        let rgba = inflate(PACKED);
        assert_eq!(rgba.len(), 2 * 24 * 4);
        let mut out = String::new();
        let image = Pixels { rgba: &rgba, w: 2, h: 24 };
        let made = Presenter::default().transmit(&any_plat(), image, "a=t", Medium::Direct, &mut out);
        assert_eq!(made, Upload::default());
        let sent = chunks(&out, "a=t");
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, "m=0");
        assert_eq!(inflate(sent[0].1), rgba);
    }

    #[test]
    fn a_long_inline_upload_goes_in_chunks() {
        // Noise, which does not get shorter.
        let mut state = 1u32;
        let noise = std::iter::repeat_with(|| {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            (state >> 24) as u8
        });
        let rgba: Vec<u8> = noise.take(64 * 64 * 4).collect();
        let mut out = String::new();
        let image = Pixels { rgba: &rgba, w: 64, h: 64 };
        Presenter::default().transmit(&any_plat(), image, "a=t", Medium::Direct, &mut out);
        let sent = chunks(&out, "a=t");
        let (last, before) = sent.split_last().expect("a chunk");
        assert!(before.len() >= 5);
        assert!(before.iter().all(|(more, chunk)| *more == "m=1" && chunk.len() == DIRECT_CHUNK));
        assert_eq!(last.0, "m=0");
        let payload: String = sent.iter().map(|(_, chunk)| *chunk).collect();
        assert_eq!(inflate(&payload), rgba);
    }

    // The next two hold every byte the terminal gets for a frame.
    #[test]
    fn a_flat_frame_replaces_the_last_image() {
        let mut p = Presenter {
            rgba: vec![0; 4 * 96 * 4],
            image: Some(ImageId(2)),
            uploads: 6,
            next_ack: 6,
            ..Presenter::default()
        };
        let mut out = String::new();
        let frame = FlatFrame { w: 4, h: 96, cols: 2, rows: 6, medium: Medium::Shm, resend: false };
        p.frame(&any_plat(), frame, 10.0, &mut out);
        assert_eq!(
            out,
            "\x1b[?2026h\x1b[H\x1b_Ga=T,f=32,s=4,v=96,i=1,p=1,C=1,q=1,t=s,S=1536;L3RtZHItNDItNw==\x1b\\\
             \x1b_Ga=d,d=I,i=2,q=2\x1b\\\x1b_Ga=q,i=5007,t=d,f=24,s=1,v=1;AAAA\x1b\\\x1b[?2026l"
        );
        assert_eq!(p.image, Some(ImageId(1)));
        assert_eq!((p.ack, p.ack_since, p.frames), (Some(ImageId(5007)), 10.0, 1));
        assert_eq!(p.sent, Upload { name: "/tmdr-42-7".to_owned(), shm: true });
    }

    #[test]
    fn a_frame_of_bands_uploads_moves_and_covers_them() {
        let mut p = Presenter { uploads: 10, next_ack: 12, ..Presenter::default() };
        let rgba = vec![0; 4 * 160 * 4];
        let band = Band { img: ImageId(20013), place: PlaceId(8), src: 0, dst: 0, h: 160 };
        let frame = BandFrame {
            id: Some(band.img),
            image: Pixels { rgba: &rgba, w: 4, h: 160 },
            cmds: &[Cmd::Unplace { img: ImageId(20008), place: PlaceId(7) }, Cmd::Place { band }],
            sprite: Sprite { id: Some(ImageId(20012)), x0: 1, x1: 3, y0: 30, y1: 54, hash: 0 },
            sprite_new: true,
            sprite_rgba: &rgba[..2 * 24 * 4],
            sprite_free: Some(ImageId(20007)),
            cell_w: 2,
            cell_h: 16,
            medium: Medium::Shm,
            resend: false,
        };
        let mut out = String::new();
        assert_eq!(p.band_frame(&any_plat(), frame, 10.0, &mut out), 2);
        let (before, rest) = out.split_once("o=z,m=0;").expect("the sprite goes inline");
        let (_, after) = rest.split_once("\x1b\\").expect("a whole command");
        assert_eq!(
            before,
            "\x1b[?2026h\x1b_Ga=t,f=32,s=4,v=160,i=20013,q=1,t=s,S=2560;L3RtZHItNDItMTE=\x1b\\\
             \x1b_Ga=d,d=I,i=20007,q=2\x1b\\\x1b_Ga=d,d=i,i=20008,p=7,q=2\x1b\\\
             \x1b[1;1H\x1b_Ga=p,i=20013,p=8,x=0,y=0,w=4,h=160,Y=0,C=1,q=2\x1b\\\
             \x1b_Ga=t,f=32,s=3,v=38,i=20012,q=1,t=d,"
        );
        assert_eq!(
            after,
            "\x1b[2;1H\x1b_Ga=p,i=20012,p=1,z=1,C=1,q=2\x1b\\\
             \x1b_Ga=q,i=5013,t=d,f=24,s=1,v=1;AAAA\x1b\\\x1b[?2026l"
        );
    }
}
