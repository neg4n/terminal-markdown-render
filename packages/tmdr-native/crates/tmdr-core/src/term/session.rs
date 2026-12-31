//! The terminal session: raw mode, the mode list, the probes (Kitty graphics and its media, size, colours), the
//! bytes it sends back, and the exact reset on the way out. What the replies mean is decided in `screen`.

use std::fmt::{self, Write as _};

use super::input::{Input, Quiet, decode_input, shorten_paste};
use super::{ImageId, Medium};
use crate::engine::tells::Colors;
use crate::frames::present::{cell_image_id, cells_reset};
use crate::sys::{Env, Errno, Fd, OwnedSlot, Plat, Sys, Winsize};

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
/// Inside tmux the graphics queries go out again after this long without an answer.
pub const TMUX_ASK_AGAIN_MS: f64 = 250.0;

/// The size a terminal has before it says its own.
const DEFAULT_SIZE: Winsize = Winsize { cols: 80, rows: 24, px_w: 0, px_h: 0 };

/// What the preview draws on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Device {
    /// The terminal this process belongs to.
    Tty,
    /// A Unix socket, with a program at its other end that shows the bytes, such as the Rex plugin. It has no settings
    /// and no size of its own: the program says the first size at the start, and later ones as in-band reports.
    Stream { socket: String, size: Winsize },
}

impl Device {
    /// PIXEL_TERMINAL_STREAM and PIXEL_TERMINAL_SIZE (`80x24,640x384`, cells and pixels) name a socket, as they do for
    /// the Pixel renderer.
    pub fn given(env: &dyn Env) -> Device {
        let Some(socket) = env.var_non_empty("PIXEL_TERMINAL_STREAM") else { return Device::Tty };
        let size = env.var("PIXEL_TERMINAL_SIZE").and_then(|text| stream_size(&text)).unwrap_or(DEFAULT_SIZE);
        Device::Stream { socket, size }
    }

    /// The open terminal, ready for raw bytes, and its size when it is known.
    fn open(&self, plat: &dyn Plat) -> Result<(Fd, Option<Winsize>), Errno> {
        match self {
            Device::Tty => {
                let fd = plat.tty_open()?;
                plat.tty_raw(fd)?;
                Ok((fd, plat.tty_size(fd).ok()))
            }
            Device::Stream { socket, size } => Ok((plat.unix_connect(socket)?, Some(*size))),
        }
    }

    /// Restores the settings and closes the terminal.
    fn close(&self, plat: &dyn Plat, fd: Fd) {
        if *self == Device::Tty {
            plat.tty_restore(fd);
        }
        plat.close(fd);
    }
}

fn stream_size(text: &str) -> Option<Winsize> {
    let pair = |text: &str| {
        let (a, b) = text.split_once('x')?;
        Some((a.parse().ok()?, b.parse().ok()?))
    };
    let (cells, pixels) = text.split_once(',').unwrap_or((text, "0x0"));
    let ((cols, rows), (px_w, px_h)) = (pair(cells)?, pair(pixels)?);
    (cols > 0 && rows > 0).then_some(Winsize { cols, rows, px_w, px_h })
}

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
    pub device: Device,
    pub input: Vec<u8>,
    pub last_read: f64,
    pub probe: Probe,
    pub probe_started: f64,
    /// Inside tmux: the graphics queries, which tmux drops while the pane waits for a redraw, and when they went out
    /// last.
    pub tmux_queries: String,
    pub tmux_asked: f64,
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
    let mut q = "\x1b]10;?\x1b\\\x1b]11;?\x1b\\".to_owned();
    for i in 0..16 {
        push(&mut q, format_args!("\x1b]4;{i};?\x1b\\"));
    }
    q
}

fn push(out: &mut String, text: fmt::Arguments<'_>) {
    out.write_fmt(text).expect("a String takes everything");
}

/// The graphics query `id` for a 1x1 image that `medium` (t=) hands over, `payload` in base64.
fn push_query(out: &mut String, id: ImageId, medium: char, payload: &str) {
    push(out, format_args!("\x1b_Gi={id},a=q,t={medium},f=24,s=1,v=1;{payload}\x1b\\"));
}

/// A sequence for the terminal outside tmux: tmux passes a DCS `tmux;` with every ESC doubled through as it is,
/// when allow-passthrough is on. pixel's graphics probe wraps its query the same way.
pub fn tmux_passthrough(seq: &str) -> String {
    format!("\x1bPtmux;{}\x1b\\", seq.replace('\x1b', "\x1b\x1b"))
}

pub fn b64(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

impl Terminal {
    pub fn closed() -> Terminal {
        Terminal {
            fd: None,
            device: Device::Tty,
            input: Vec::new(),
            last_read: 0.0,
            probe: Probe::Waiting,
            probe_started: 0.0,
            tmux_queries: String::new(),
            tmux_asked: 0.0,
            graphics_ok: false,
            shm_ok: false,
            file_ok: false,
            medium: Medium::Direct,
            probe_shm: None,
            probe_file: None,
            size: DEFAULT_SIZE,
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

    /// Opens the terminal, installs the crash reset, writes the mode list and every probe in one write.
    pub fn enter(&mut self, sys: Sys<'_>, now: f64) -> Result<(), Errno> {
        let plat = sys.plat;
        self.device = Device::given(sys.env);
        let (fd, size) = self.device.open(plat)?;
        self.fd = Some(fd);
        self.size = size.unwrap_or(self.size);
        // At the other end of a socket is no pane of tmux, whatever the environment says.
        self.tmux = self.device == Device::Tty && sys.env.var_non_empty("TMUX").is_some();
        if self.tmux {
            self.reset = cells_reset(cell_image_id(plat.pid())) + TERMINAL_RESET;
        } else {
            TERMINAL_RESET.clone_into(&mut self.reset);
        }
        plat.crash_reset(fd, &self.reset);
        self.probe_started = now;
        self.asked_at = now;
        // 1x1 RGB pixels: what each medium probe hands over.
        let pixel = [0, 0, 0];
        let probe_shm = format!("/tmdr-probe-{}", plat.pid());
        let shm_made = plat.shm_put(&probe_shm, &pixel).is_ok();
        if shm_made {
            plat.crash_owned(OwnedSlot::ProbeShm, true, &probe_shm);
            self.probe_shm = Some(probe_shm);
        }
        if let Ok(probe_file) = plat.temp_put(&pixel) {
            plat.crash_owned(OwnedSlot::ProbeFile, false, &probe_file);
            self.probe_file = Some(probe_file);
        }
        // Inside tmux the Kitty queries go to the terminal outside it, which answers through tmux.
        let mut graphics = String::new();
        push_query(&mut graphics, PROBE_ID, 'd', "AAAA");
        if shm_made && let Some(name) = &self.probe_shm {
            push_query(&mut graphics, SHM_PROBE_ID, 's', &b64(name.as_bytes()));
        }
        if let Some(path) = &self.probe_file {
            push_query(&mut graphics, FILE_PROBE_ID, 't', &b64(path.as_bytes()));
        }
        // tmux drops what passes through while the pane waits for a redraw, which entering the alternate screen asks
        // for: inside tmux the queries go first.
        let mut out = String::new();
        if self.tmux {
            push_query(&mut graphics, LAST_PROBE_ID, 'd', "AAAA");
            self.tmux_queries = tmux_passthrough(&graphics);
            self.tmux_asked = now;
            out.push_str(&self.tmux_queries);
        }
        out.push_str(TERMINAL_ENTER);
        out.push_str("\x1b[?2031$p\x1b[?1016$p\x1b[?u");
        out.push_str(&color_queries());
        out.push_str("\x1b[16t");
        if !self.tmux {
            out.push_str(&graphics);
        }
        out.push_str("\x1b[>0q\x1b[c");
        self.colors_round = true;
        self.write(plat, &out);
        Ok(())
    }

    pub fn is_stream(&self) -> bool {
        matches!(self.device, Device::Stream { .. })
    }

    /// Milliseconds until the graphics queries are due again, inside tmux.
    pub fn asks_again_in(&self, now: f64) -> Option<f64> {
        let waits = self.tmux && self.probe == Probe::Waiting;
        waits.then_some(TMUX_ASK_AGAIN_MS - (now - self.tmux_asked))
    }

    /// Asks the terminal to put `text` on the clipboard (OSC 52). It knows its display server, also over SSH.
    pub fn to_clipboard(&self, plat: &dyn Plat, text: &str) {
        let seq = format!("\x1b]52;c;{}\x1b\\", b64(text.as_bytes()));
        self.write(plat, &if self.tmux { tmux_passthrough(&seq) } else { seq });
    }

    /// Writes to the terminal; false once it is gone.
    pub fn write(&self, plat: &dyn Plat, s: &str) -> bool {
        self.fd.is_some_and(|fd| plat.write_all(fd, s.as_bytes()).is_ok())
    }

    /// The DA1 that follows every probe arrived: what did not answer is not there. Removes probe files nobody took.
    pub fn probes_done(&mut self, plat: &dyn Plat) {
        if self.probe != Probe::Waiting {
            return;
        }
        self.probe = if self.graphics_ok { Probe::Supported } else { Probe::Unsupported };
        self.medium = if self.shm_ok {
            Medium::Shm
        } else if self.file_ok {
            Medium::File
        } else {
            Medium::Direct
        };
        self.drop_probes(plat);
        if !self.kitty_keys {
            self.write(plat, "\x1b[>4;2m");
        }
    }

    /// Removes the medium probes' shared memory object and file, which a terminal that has neither leaves behind.
    fn drop_probes(&mut self, plat: &dyn Plat) {
        if let Some(name) = self.probe_shm.take() {
            let _ = plat.shm_unlink(&name);
            plat.crash_owned(OwnedSlot::ProbeShm, true, "");
        }
        if let Some(path) = self.probe_file.take() {
            let _ = plat.unlink(&path);
            plat.crash_owned(OwnedSlot::ProbeFile, false, "");
        }
    }

    /// Queries went out less than PROBE_TIMEOUT_MS ago whose replies have not all come: the probe, or a round of
    /// colour queries. A lone ESC that waits for more is then the start of a reply cut between two reads, not the
    /// escape key.
    pub fn owes_replies(&self, now: f64) -> bool {
        (self.probe == Probe::Waiting || self.colors_round) && now - self.asked_at < PROBE_TIMEOUT_MS
    }

    /// Reads what the terminal sent; false when it is gone.
    pub fn read_all(&mut self, plat: &dyn Plat, now: f64) -> bool {
        let Some(fd) = self.fd else { return false };
        let mut chunk = [0; 65536];
        loop {
            match plat.read(fd, &mut chunk) {
                Ok(0) => return false,
                Ok(n) => {
                    self.input.extend_from_slice(&chunk[..n]);
                    self.last_read = now;
                }
                Err(errno) => return matches!(errno, Errno::EAGAIN | Errno::EINTR),
            }
        }
    }

    /// Decodes what is complete, and what is cut off when it has been `quiet` for long enough.
    pub fn decode(&mut self, quiet: Quiet) -> Vec<Input> {
        let mut out = Vec::new();
        let used = decode_input(&self.input, &mut out, quiet);
        self.input.drain(..used);
        shorten_paste(&mut self.input);
        out
    }

    /// The pane in device pixels, from TIOCGWINSZ, CSI 48 t or cells times the cell size; 0 when unknown.
    pub fn pixels_wide(&self) -> u32 {
        if self.size.px_w > 0 { self.size.px_w } else { self.cell_w * self.size.cols }
    }

    pub fn pixels_high(&self) -> u32 {
        if self.size.px_h > 0 { self.size.px_h } else { self.cell_h * self.size.rows }
    }

    /// A cell's size in pixels; 16x34 when the terminal says nothing.
    pub fn cell(&self) -> (u32, u32) {
        let Winsize { cols, rows, px_w, px_h } = self.size;
        if px_w > 0 && cols > 0 && px_h > 0 && rows > 0 {
            (px_w / cols, px_h / rows)
        } else if self.cell_w > 0 && self.cell_h > 0 {
            (self.cell_w, self.cell_h)
        } else {
            (16, 34)
        }
    }

    /// Writes the reset, once. False when the terminal reads nothing.
    pub fn hand_back(&mut self, plat: &dyn Plat) -> bool {
        let Some(fd) = self.fd else { return false };
        let reset = std::mem::take(&mut self.reset);
        let written = self.write(plat, &reset);
        // A terminal that reads nothing has no room for it until what it has not read is dropped.
        if !written && self.device == Device::Tty {
            plat.tty_drop_output(fd);
            self.write(plat, &reset);
        }
        written
    }

    /// Writes the reset, if that is still to do, and gives the terminal back. Safe to call twice.
    pub fn leave(&mut self, plat: &dyn Plat) {
        self.drop_probes(plat);
        if !self.reset.is_empty() {
            self.hand_back(plat);
        }
        if let Some(fd) = self.fd.take() {
            self.device.close(plat, fd);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys::fake::Fake;

    const COLORS: &str = "\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b]4;0;?\x1b\\\x1b]4;1;?\x1b\\\x1b]4;2;?\x1b\\\x1b]4;3;?\x1b\\\x1b]4;4;?\x1b\\\x1b]4;5;?\x1b\\\x1b]4;6;?\x1b\\\x1b]4;7;?\x1b\\\x1b]4;8;?\x1b\\\x1b]4;9;?\x1b\\\x1b]4;10;?\x1b\\\x1b]4;11;?\x1b\\\x1b]4;12;?\x1b\\\x1b]4;13;?\x1b\\\x1b]4;14;?\x1b\\\x1b]4;15;?\x1b\\";

    fn entered(fake: &Fake) -> Terminal {
        let mut term = Terminal::closed();
        term.enter(fake.sys(), 5.0).unwrap();
        term
    }

    #[test]
    fn the_reset_bytes_are_pixels() {
        assert_eq!(TERMINAL_RESET.len(), 124);
        assert!(TERMINAL_RESET.starts_with("\x1b\\\x1b[?2026l"));
        assert!(TERMINAL_RESET.ends_with("\x1b[?25h\x1b[?1049l"));
        assert_eq!(color_queries(), COLORS);
    }

    #[test]
    fn tmux_passthrough_doubles_every_esc() {
        assert_eq!(tmux_passthrough("\x1b_Ga=q\x1b\\"), "\x1bPtmux;\x1b\x1b_Ga=q\x1b\x1b\\\x1b\\");
    }

    // Here and below: every byte the terminal gets.
    #[test]
    fn entering_sends_the_modes_and_every_probe_in_one_write() {
        let fake = Fake::default();
        let term = entered(&fake);
        assert_eq!(
            fake.calls(),
            [
                "tty_open",
                "tty_raw 3",
                "tty_size 3",
                &format!("crash_reset 3 {TERMINAL_RESET}"),
                "shm_put /tmdr-probe-42 [0, 0, 0]",
                "crash_owned ProbeShm true /tmdr-probe-42",
                "temp_put [0, 0, 0]",
                "crash_owned ProbeFile false /tmp/probe",
                &format!(
                    "write_all 3 {TERMINAL_ENTER}\x1b[?2031$p\x1b[?1016$p\x1b[?u{COLORS}\x1b[16t\x1b_Gi=4207,a=q,t=d,f=24,s=1,v=1;AAAA\x1b\\\x1b_Gi=4208,a=q,t=s,f=24,s=1,v=1;L3RtZHItcHJvYmUtNDI=\x1b\\\x1b_Gi=4209,a=q,t=t,f=24,s=1,v=1;L3RtcC9wcm9iZQ==\x1b\\\x1b[>0q\x1b[c"
                ),
            ]
        );
        assert_eq!(term.cell(), (18, 40));
        assert!(term.owes_replies(3004.0) && !term.owes_replies(3005.0));
    }

    #[test]
    fn a_socket_is_no_pane_of_tmux() {
        let mut fake = Fake::default();
        fake.env.insert("TMUX", "/tmp/tmux");
        fake.env.insert("PIXEL_TERMINAL_STREAM", "/t.sock");
        let term = entered(&fake);
        assert!(!term.tmux);
        assert_eq!(term.reset, TERMINAL_RESET);
    }

    #[test]
    fn inside_tmux_the_graphics_queries_go_first_and_through_it() {
        let mut fake = Fake::default();
        fake.env.insert("TMUX", "/tmp/tmux");
        let mut term = entered(&fake);
        assert_eq!(term.reset, format!("\x1bPtmux;\x1b\x1b_Ga=d,d=I,i=58,q=2\x1b\x1b\\\x1b\\{TERMINAL_RESET}"));
        let write = fake.calls().pop().unwrap();
        assert!(write.starts_with("write_all 3 \x1bPtmux;\x1b\x1b_Gi=4207,a=q,t=d,f=24,s=1,v=1;AAAA\x1b\x1b\\"));
        assert!(write.contains(&format!(
            "\x1b\x1b_Gi=4210,a=q,t=d,f=24,s=1,v=1;AAAA\x1b\x1b\\\x1b\\{TERMINAL_ENTER}\x1b[?2031$p"
        )));
        assert!(write.ends_with("\x1b[16t\x1b[>0q\x1b[c"));
        term.to_clipboard(&fake, "a");
        assert_eq!(fake.calls(), ["write_all 3 \x1bPtmux;\x1b\x1b]52;c;YQ==\x1b\x1b\\\x1b\\"]);
        term.leave(&fake);
    }

    #[test]
    fn the_probe_picks_the_best_medium_and_cleans_up_once() {
        let fake = Fake::default();
        for (shm_ok, file_ok, medium) in
            [(true, true, Medium::Shm), (false, true, Medium::File), (false, false, Medium::Direct)]
        {
            let mut term = Terminal { graphics_ok: true, shm_ok, file_ok, ..entered(&fake) };
            fake.calls();
            term.probes_done(&fake);
            assert_eq!((term.probe, term.medium), (Probe::Supported, medium));
            let removed = [
                "shm_unlink /tmdr-probe-42",
                "crash_owned ProbeShm true ",
                "unlink /tmp/probe",
                "crash_owned ProbeFile false ",
            ];
            assert_eq!(fake.calls(), [removed.as_slice(), &["write_all 3 \x1b[>4;2m"]].concat());
            term.probes_done(&fake);
            assert_eq!(fake.calls(), [""; 0]);
        }
    }

    #[test]
    fn leaving_a_terminal_that_reads_nothing_drops_its_output_first() {
        let fake = Fake::default();
        let mut term = Terminal { kitty_keys: true, ..entered(&fake) };
        term.probes_done(&fake);
        fake.calls();
        fake.stuck_writes.set(1);
        term.leave(&fake);
        let reset = format!("write_all 3 {TERMINAL_RESET}");
        assert_eq!(fake.calls(), [&reset, "tty_drop_output 3", &reset, "tty_restore 3", "close 3"]);
        term.leave(&fake);
        assert!(!term.write(&fake, "x"));
        assert_eq!(fake.calls(), [""; 0]);
    }

    #[test]
    fn a_socket_is_a_terminal_without_settings() {
        let mut fake = Fake::default();
        fake.env.extend([("PIXEL_TERMINAL_STREAM", "/t.sock"), ("PIXEL_TERMINAL_SIZE", "90x30,810x600")]);
        let mut term = entered(&fake);
        assert_eq!(term.size, Winsize { cols: 90, rows: 30, px_w: 810, px_h: 600 });
        let calls = fake.calls();
        assert_eq!(calls[0], "unix_connect /t.sock");
        assert_eq!(calls[1], format!("crash_reset 5 {TERMINAL_RESET}"));
        assert!(calls.last().unwrap().starts_with(&format!("write_all 5 {TERMINAL_ENTER}")));
        // A reader that takes nothing gets the reset once: there is no output to drop.
        term.probes_done(&fake);
        fake.calls();
        fake.stuck_writes.set(1);
        term.leave(&fake);
        assert_eq!(fake.calls(), [&format!("write_all 5 {TERMINAL_RESET}"), "close 5"]);
    }

    #[test]
    fn a_sockets_size_comes_with_its_name() {
        for (text, size) in [
            ("80x24,640x384", Winsize { cols: 80, rows: 24, px_w: 640, px_h: 384 }),
            ("100x40", Winsize { cols: 100, rows: 40, px_w: 0, px_h: 0 }),
            ("0x40", DEFAULT_SIZE),
            ("wide", DEFAULT_SIZE),
            ("", DEFAULT_SIZE),
        ] {
            let mut fake = Fake::default();
            fake.env.extend([("PIXEL_TERMINAL_STREAM", "/t.sock"), ("PIXEL_TERMINAL_SIZE", text)]);
            assert_eq!(Device::given(&fake), Device::Stream { socket: "/t.sock".to_owned(), size }, "{text}");
        }
        assert_eq!(Device::given(&Fake::default()), Device::Tty);
    }

    #[test]
    fn a_sequence_cut_between_two_reads_waits_for_its_end() {
        let fake = Fake::default();
        let mut term = entered(&fake);
        fake.reads.borrow_mut().extend([Ok(b"\x1b[".to_vec()), Err(Errno::EINTR), Ok(b"I".to_vec())]);
        assert!(term.read_all(&fake, 1.0));
        assert_eq!(term.decode(Quiet::No), []);
        assert!(term.read_all(&fake, 2.0));
        assert_eq!(term.decode(Quiet::No), [Input::Focus { gained: true }]);
        assert_eq!((term.input.as_slice(), term.last_read), (b"".as_slice(), 2.0));
        fake.reads.borrow_mut().push_back(Ok(vec![]));
        assert!(!term.read_all(&fake, 3.0));
    }

    #[test]
    fn the_panes_size_comes_from_the_tty_else_from_the_cells() {
        let mut term = Terminal::closed();
        assert_eq!((term.pixels_wide(), term.pixels_high(), term.cell()), (0, 0, (16, 34)));
        (term.cell_w, term.cell_h) = (9, 20);
        assert_eq!((term.pixels_wide(), term.pixels_high(), term.cell()), (720, 480, (9, 20)));
        term.size = Winsize { cols: 10, rows: 10, px_w: 105, px_h: 211 };
        assert_eq!((term.pixels_wide(), term.pixels_high(), term.cell()), (105, 211, (10, 21)));
    }
}
