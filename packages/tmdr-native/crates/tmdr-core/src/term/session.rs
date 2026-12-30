//! The terminal session: raw mode, the mode list, the probes (Kitty graphics and its media, size, colours), the
//! bytes it sends back, and the exact reset on the way out. What the replies mean is decided in `screen`.

#![expect(unused_variables, reason = "not ported yet")]

use super::input::Input;
use super::{ImageId, Medium};
use crate::engine::tells::Colors;
use crate::sys::{Errno, Fd, Plat, Sys, Winsize};

/// src/pixel-launcher.ts TERMINAL_RESET, byte for byte.
pub const TERMINAL_RESET: &str = "\x1b\\\x1b[?2026l\x1b_Ga=d,d=A,q=2\x1b\\\x1b[>4;0m\x1b[?2031l\x1b[?2033l\x1b[0m\x1b[0 q\x1b[<u\x1b[?2048l\x1b[?2004l\x1b[?1004l\x1b[?1016l\x1b[?1006l\x1b[?1003l\x1b[?25h\x1b[?1049l";

/// The modes a preview runs in: alternate screen, no cursor, any-event SGR mouse, focus, bracketed paste, in-band
/// resize, Kitty keyboard (disambiguate). Pixel mouse (1016) and scheme reports (2031) follow once DECRQM says so.
pub const TERMINAL_ENTER: &str = "\x1b[?1049h\x1b[?25l\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[?2048h\x1b[>1u";

pub const NO_GRAPHICS_MESSAGE: &str = "this terminal cannot show images, because it has no Kitty graphics protocol.\nRun it in Ghostty, kitty, WezTerm or Rex.";
pub const TMUX_MESSAGE: &str = "tmux does not pass images through to the terminal. Add this line to ~/.tmux.conf and reload it:\n  set -g allow-passthrough on";

pub const PROBE_ID: ImageId = ImageId(4207);
pub const SHM_PROBE_ID: ImageId = ImageId(4208);
pub const FILE_PROBE_ID: ImageId = ImageId(4209);
/// Inside tmux, the last graphics query of the probe. tmux answers the DA1 that ends the probe itself, before the
/// terminal outside has answered the queries passed through to it, so the probe ends when this one's reply arrives
/// (the terminal answers queries in order), or at the timeout when nothing outside speaks the protocol.
pub const LAST_PROBE_ID: ImageId = ImageId(4210);
pub const PROBE_TIMEOUT_MS: f64 = 3000.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Probe {
    Waiting,
    Supported,
    Unsupported,
}

#[derive(Debug)]
pub struct Terminal {
    /// None before `enter` and after `leave`.
    pub fd: Option<Fd>,
    pub raw: bool,
    pub input: Vec<u8>,
    pub last_read: f64,
    pub probe: Probe,
    pub probe_started: f64,
    pub graphics_ok: bool,
    pub shm_ok: bool,
    pub file_ok: bool,
    pub medium: Medium,
    /// The medium probes' shared memory object and file, while they may be there.
    pub probe_shm: Option<String>,
    pub probe_file: Option<String>,
    pub size: Winsize,
    pub cell_w: u32,
    pub cell_h: u32,
    pub pixels: bool,
    pub kitty_keys: bool,
    /// Colours collected by the current round of OSC queries; complete at the DA1 that ends the round. What did not
    /// answer stays unreported.
    pub reported: Colors,
    pub colors_round: bool,
    /// When the last round of queries went out.
    pub asked_at: f64,
    /// Inside tmux: graphics go through its passthrough and show through Unicode placeholders (frames::present).
    pub tmux: bool,
    /// What leave() and a crash write: TERMINAL_RESET, after the deletion of the placeholder image inside tmux,
    /// where the reset's own `a=d` never reaches the terminal.
    pub reset: String,
}

/// The queries for the terminal's colours, ended by DA1 so the round has a known end.
pub fn color_queries() -> String {
    todo!("term.blood color_queries")
}

/// A sequence for the terminal outside tmux: tmux passes a DCS `tmux;` with every ESC doubled through as it is,
/// when allow-passthrough is on. pixel's graphics probe wraps its query the same way.
pub fn tmux_passthrough(seq: &str) -> String {
    todo!("term.blood tmux_passthrough")
}

pub fn b64(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

impl Terminal {
    pub fn closed() -> Terminal {
        Terminal {
            fd: None,
            raw: false,
            input: Vec::new(),
            last_read: 0.0,
            probe: Probe::Waiting,
            probe_started: 0.0,
            graphics_ok: false,
            shm_ok: false,
            file_ok: false,
            medium: Medium::Direct,
            probe_shm: None,
            probe_file: None,
            size: Winsize { cols: 80, rows: 24, px_w: 0, px_h: 0 },
            cell_w: 0,
            cell_h: 0,
            pixels: false,
            kitty_keys: false,
            reported: Colors::UNREPORTED,
            colors_round: false,
            asked_at: 0.0,
            tmux: false,
            reset: TERMINAL_RESET.to_owned(),
        }
    }

    /// Opens /dev/tty in raw mode, installs the crash reset, writes the mode list and every probe in one write.
    pub fn enter(&mut self, sys: Sys<'_>, now: f64) -> Result<(), Errno> {
        todo!("term.blood Terminal.enter")
    }

    /// Asks the terminal to put `text` on the clipboard (OSC 52). It knows its display server, also over SSH.
    pub fn to_clipboard(&self, plat: &dyn Plat, text: &str) {
        todo!("term.blood Terminal.to_clipboard")
    }

    /// Writes to the terminal; false once it is gone.
    pub fn write(&self, plat: &dyn Plat, s: &str) -> bool {
        todo!("term.blood Terminal.write")
    }

    /// The DA1 that follows every probe arrived: what did not answer is not there. Removes probe files nobody took.
    pub fn probes_done(&mut self, plat: &dyn Plat) {
        todo!("term.blood Terminal.probes_done")
    }

    /// Queries went out less than PROBE_TIMEOUT_MS ago whose replies have not all come: the probe, or a round of
    /// colour queries. A lone ESC that waits for more is then the start of a reply cut between two reads, not the
    /// escape key.
    pub fn owes_replies(&self, now: f64) -> bool {
        todo!("term.blood Terminal.owes_replies")
    }

    /// Reads what the terminal sent; false when the tty is gone.
    pub fn read_all(&mut self, plat: &dyn Plat, now: f64) -> bool {
        todo!("term.blood Terminal.read_all")
    }

    /// Decodes what is complete; `settled` treats a cut-off sequence (a lone ESC) as typed.
    pub fn decode(&mut self, settled: bool) -> Vec<Input> {
        todo!("term.blood Terminal.decode")
    }

    /// The pane in device pixels, from TIOCGWINSZ, CSI 48 t or cells times the cell size; 0 when unknown.
    pub fn pixels_wide(&self) -> u32 {
        todo!("term.blood Terminal.pixels_wide")
    }

    pub fn pixels_high(&self) -> u32 {
        todo!("term.blood Terminal.pixels_high")
    }

    /// A cell's size in pixels; 16x34 when the terminal says nothing.
    pub fn cell(&self) -> (u32, u32) {
        todo!("term.blood Terminal.cell")
    }

    /// Writes the reset and restores the tty's settings. Safe to call twice.
    pub fn leave(&mut self, plat: &dyn Plat) {
        todo!("term.blood Terminal.leave")
    }
}
