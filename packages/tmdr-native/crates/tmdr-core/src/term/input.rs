//! Decoding what the terminal sends: Kitty CSI-u keys and legacy keys, SGR mouse in cells or pixels, focus, bracketed
//! paste, in-band resize, colour reports, mode reports, and Kitty graphics replies. Pure: bytes in, inputs out.

use super::keys::{
    KEY_BACKSPACE, KEY_DELETE, KEY_DOWN, KEY_END, KEY_ENTER, KEY_ESCAPE, KEY_F1, KEY_F13, KEY_HOME, KEY_INSERT,
    KEY_LEFT, KEY_PAGE_DOWN, KEY_PAGE_UP, KEY_RIGHT, KEY_SPACE, KEY_TAB, KEY_UP, KeyKind, MOD_ALT, MOD_CTRL, MOD_SHIFT,
};
use super::{ImageId, Rgb};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MouseKind {
    Press,
    Release,
    Drag,
    Move,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Input {
    Key {
        code: u32,
        mods: u8,
        kind: KeyKind,
        text: String,
    },
    /// x and y are 0-based pixels when `pixels`, else 0-based cells.
    Mouse {
        kind: MouseKind,
        button: u8,
        x: u32,
        y: u32,
        mods: u8,
        pixels: bool,
    },
    Wheel {
        x: u32,
        y: u32,
        dx: i32,
        dy: i32,
        mods: u8,
        pixels: bool,
    },
    Paste {
        text: String,
    },
    Focus {
        gained: bool,
    },
    /// The answer to CSI 5 n: everything written before it is taken.
    Status,
    InbandSize {
        rows: u32,
        cols: u32,
        px_h: u32,
        px_w: u32,
    },
    CellSize {
        w: u32,
        h: u32,
    },
    WindowSize {
        w: u32,
        h: u32,
    },
    Foreground {
        rgb: Rgb,
    },
    Background {
        rgb: Rgb,
    },
    Palette {
        index: u32,
        rgb: Rgb,
    },
    SchemeChanged {
        dark: bool,
    },
    ImageReply {
        id: ImageId,
        ok: bool,
    },
    ModeReport {
        mode: u32,
        value: u32,
    },
    KittyFlags {
        flags: u32,
    },
    DeviceAttrs,
}

/// Pixels a wheel tick scrolls, as on macOS.
pub const WHEEL_STEP: i32 = 40;

/// Longer than this, a CSI without an end is dropped; a string sequence (OSC, APC, DCS) after `STRING_MAX`.
const CSI_MAX: usize = 4096;
const STRING_MAX: usize = 65536;
/// Bytes of a paste that count. The rest is dropped.
const PASTE_MAX: usize = 1 << 20;
const PASTE_START: &[u8] = b"\x1b[200~";
const PASTE_END: &[u8] = b"\x1b[201~";

/// How long nothing more has come.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quiet {
    /// More may be on its way.
    No,
    /// Long enough that ESC, alone or with one more byte, was typed.
    Short,
    /// Long enough that the end of what is cut off never comes.
    Long,
}

impl Input {
    /// A key press that types no text of its own.
    fn press(code: u32, mods: u8) -> Input {
        Input::Key { code, mods, kind: KeyKind::Press, text: String::new() }
    }
}

/// Decodes complete sequences from `buf` into `out` and answers how many bytes it used. A sequence cut off at the end
/// is left for the next read, unless `quiet` says that its end does not come.
pub fn decode_input(buf: &[u8], out: &mut Vec<Input>, quiet: Quiet) -> usize {
    let mut at = 0;
    while at < buf.len() {
        let Some(used) = decode_one(&buf[at..], out, quiet) else { break };
        at += used;
    }
    at
}

/// Decodes what `buf`, which is not empty, starts with. Answers the bytes used, or none when it is cut off.
fn decode_one(buf: &[u8], out: &mut Vec<Input>, quiet: Quiet) -> Option<usize> {
    if let Some(used) = sequence(buf, out, quiet) {
        return Some(used);
    }
    match (quiet, buf) {
        (Quiet::No, _) => None,
        (_, [0x1b]) => {
            out.push(Input::press(KEY_ESCAPE, 0));
            Some(1)
        }
        (_, [0x1b, 0x1b]) => {
            out.push(Input::press(KEY_ESCAPE, MOD_ALT));
            Some(2)
        }
        (_, [0x1b, b'[' | b']' | b'_' | b'P' | b'O']) => alt_key(buf, out),
        // A character that is cut off.
        (_, [first, ..]) if *first != 0x1b => Some(buf.len()),
        (Quiet::Short, _) => None,
        (Quiet::Long, _) => {
            if let Some(text) = buf.strip_prefix(PASTE_START) {
                out.push(pasted(text));
            }
            Some(buf.len())
        }
    }
}

/// `decode_one` for what is whole. The functions below also answer the bytes used, or none when `buf` is cut off.
fn sequence(buf: &[u8], out: &mut Vec<Input>, quiet: Quiet) -> Option<usize> {
    if buf[0] != 0x1b {
        return plain_key(buf, false, out);
    }
    match buf.get(1)? {
        0x1b => esc_esc(buf, out, quiet),
        b'[' => csi(buf, out),
        b']' => string_seq(buf, StringSeq::Osc, out),
        b'_' => string_seq(buf, StringSeq::Apc, out),
        b'P' => string_seq(buf, StringSeq::Dcs, out),
        b'O' => match letter_code(*buf.get(2)?) {
            Some(code) => {
                out.push(Input::press(code, 0));
                Some(3)
            }
            None => alt_key(buf, out),
        },
        _ => alt_key(buf, out),
    }
}

/// ESC before a key: alt.
fn alt_key(buf: &[u8], out: &mut Vec<Input>) -> Option<usize> {
    Some(plain_key(&buf[1..], true, out)? + 1)
}

/// ESC before a key that is a sequence itself is alt too. Before anything else it is the escape key.
fn esc_esc(buf: &[u8], out: &mut Vec<Input>, quiet: Quiet) -> Option<usize> {
    let rest = &buf[1..];
    if matches!(rest.get(1)?, b'[' | b'O') && !rest.starts_with(PASTE_START) {
        let mut inner = Vec::new();
        let used = decode_one(rest, &mut inner, quiet)?;
        if let [Input::Key { mods, .. }] = &mut inner[..] {
            *mods |= MOD_ALT;
            out.append(&mut inner);
            return Some(used + 1);
        }
    }
    out.push(Input::press(KEY_ESCAPE, 0));
    Some(1)
}

/// The key a final letter names, after SS3 and in a CSI alike.
fn letter_code(c: u8) -> Option<u32> {
    Some(match c {
        b'A' => KEY_UP,
        b'B' => KEY_DOWN,
        b'C' => KEY_RIGHT,
        b'D' => KEY_LEFT,
        b'H' => KEY_HOME,
        b'F' => KEY_END,
        b'P' => KEY_F1,
        b'Q' => KEY_F1 + 1,
        b'R' => KEY_F1 + 2,
        b'S' => KEY_F1 + 3,
        _ => return None,
    })
}

/// A byte or a UTF-8 character outside an escape sequence; with `alt`, one after ESC, which types nothing.
fn plain_key(buf: &[u8], alt: bool, out: &mut Vec<Input>) -> Option<usize> {
    let alt_mod = if alt { MOD_ALT } else { 0 };
    let c = buf[0];
    let (code, mods) = match c {
        b'\r' | b'\n' => (KEY_ENTER, 0),
        b'\t' => (KEY_TAB, 0),
        0x7f | 0x08 => (KEY_BACKSPACE, 0),
        0 => (KEY_SPACE, MOD_CTRL),
        1..32 => (u32::from(c) + 96, MOD_CTRL),
        _ => {
            // No character is longer than four bytes.
            let chunk = buf[..buf.len().min(4)].utf8_chunks().next()?;
            let Some(first) = chunk.valid().chars().next() else {
                // A character cut short types nothing, and what follows it counts. At the end the rest may still come.
                let bad = chunk.invalid().len();
                let whole = bad < buf.len() || std::str::from_utf8(buf).is_err_and(|e| e.error_len().is_some());
                return whole.then_some(bad);
            };
            let shift = if first.is_ascii_uppercase() { MOD_SHIFT } else { 0 };
            let text = if alt { String::new() } else { first.into() };
            let code = first.to_ascii_lowercase().into();
            out.push(Input::Key { code, mods: shift | alt_mod, kind: KeyKind::Press, text });
            return Some(first.len_utf8());
        }
    };
    out.push(Input::press(code, mods | alt_mod));
    Some(1)
}

/// The parameter bytes of a CSI, read where they lie: `;` separates the numbers, `:` a number's sub-parameters. A
/// missing number is 0, and a byte that is none of these does not count.
#[derive(Clone, Copy)]
struct Params<'a>(&'a [u8]);

impl<'a> Params<'a> {
    fn is_empty(self) -> bool {
        !self.0.iter().any(|c| matches!(c, b'0'..=b'9' | b':' | b';'))
    }

    /// Parameter `i` and its sub-parameters.
    fn subs(self, i: usize) -> Option<impl Iterator<Item = u32> + use<'a>> {
        if self.is_empty() {
            return None;
        }
        Some(self.0.split(|c| *c == b';').nth(i)?.split(|c| *c == b':').map(number))
    }

    fn sub(self, i: usize, j: usize, fallback: u32) -> u32 {
        self.subs(i).and_then(|mut subs| subs.nth(j)).unwrap_or(fallback)
    }

    fn get(self, i: usize, fallback: u32) -> u32 {
        self.sub(i, 0, fallback)
    }
}

/// The digits in `bytes` as a number. Past nine digits the rest is ignored, so it always fits.
fn number(bytes: &[u8]) -> u32 {
    let digits = bytes.iter().filter(|c| c.is_ascii_digit());
    digits.fold(0, |n, c| if n < 100_000_000 { n * 10 + u32::from(c - b'0') } else { n })
}

/// Kitty's modifier parameter (1 + bits) as tmdr's bits: shift 1, alt 2, ctrl 4, super 8.
fn mods_of(m: u32) -> u8 {
    (m.saturating_sub(1) & 15) as u8
}

fn kind_of(e: u32) -> KeyKind {
    match e {
        2 => KeyKind::Repeat,
        3 => KeyKind::Release,
        _ => KeyKind::Press,
    }
}

/// How many bytes `buf` starts with that are in `range`.
fn run(buf: &[u8], range: std::ops::RangeInclusive<u8>) -> usize {
    buf.iter().take_while(|c| range.contains(c)).count()
}

fn csi(buf: &[u8], out: &mut Vec<Input>) -> Option<usize> {
    // ESC [ then parameter bytes 0x30-0x3F, intermediates 0x20-0x2F, one final byte 0x40-0x7E.
    let lead = buf.get(2).copied().filter(|c| matches!(c, b'<' | b'?' | b'>' | b'='));
    let start = if lead.is_some() { 3 } else { 2 };
    let end = start + run(&buf[start..], 0x30..=0x3F);
    let last = end + run(&buf[end..], 0x20..=0x2F);
    let Some(&fin) = buf.get(last) else {
        return (last > CSI_MAX).then_some(last);
    };
    if !matches!(fin, 0x40..=0x7E) {
        // No final byte: ESC [ was typed, or something else cut the sequence short.
        return if last == 2 { alt_key(buf, out) } else { Some(last) };
    }
    let inter = buf[end..last].last();
    let used = last + 1;
    let p = Params(&buf[start..end]);
    match (lead, fin) {
        (Some(b'<'), b'M' | b'm') => out.push(sgr_mouse(p, fin == b'm')),
        (Some(b'?'), b'u') => out.push(Input::KittyFlags { flags: p.get(0, 0) }),
        (Some(b'?'), b'y') if inter == Some(&b'$') => {
            out.push(Input::ModeReport { mode: p.get(0, 0), value: p.get(1, 0) });
        }
        (Some(b'?'), b'n') if p.get(0, 0) == 997 => out.push(Input::SchemeChanged { dark: p.get(1, 0) == 1 }),
        (Some(b'?'), b'c') => out.push(Input::DeviceAttrs),
        (Some(_), _) => {}
        (None, b'I') if p.is_empty() => out.push(Input::Focus { gained: true }),
        (None, b'n') if p.get(0, 9) == 0 => out.push(Input::Status),
        (None, b'O') if p.is_empty() => out.push(Input::Focus { gained: false }),
        (None, b't') => match p.get(0, 0) {
            48 => out.push(Input::InbandSize {
                rows: p.get(1, 0),
                cols: p.get(2, 0),
                px_h: p.get(3, 0),
                px_w: p.get(4, 0),
            }),
            6 => out.push(Input::CellSize { h: p.get(1, 0), w: p.get(2, 0) }),
            4 => out.push(Input::WindowSize { h: p.get(1, 0), w: p.get(2, 0) }),
            _ => {}
        },
        (None, b'~') if p.get(0, 0) == 200 => return paste(buf, used, out),
        (None, b'u') => {
            let typed = p.subs(2).into_iter().flatten();
            let Some(code) = kitty_code(p.get(0, 0)) else { return Some(used) };
            out.push(Input::Key {
                code,
                mods: mods_of(p.sub(1, 0, 1)),
                kind: kind_of(p.sub(1, 1, 1)),
                text: typed.filter(|cp| *cp > 0).filter_map(char::from_u32).collect(),
            });
        }
        // modifyOtherKeys: CSI 27 ; modifiers ; code ~
        (None, b'~') if p.get(0, 0) == 27 => out.push(Input::press(p.get(2, 0), mods_of(p.get(1, 1)))),
        (None, _) => {
            if let Some(code) = legacy_code(fin, p.get(0, 1)) {
                let (mods, kind) = (mods_of(p.sub(1, 0, 1)), kind_of(p.sub(1, 1, 1)));
                out.push(Input::Key { code, mods, kind, text: String::new() });
            }
        }
    }
    Some(used)
}

/// Kitty's number of a key as tmdr's code. None for keys the page has no use for, such as caps lock and F13.
fn kitty_code(code: u32) -> Option<u32> {
    const PAD_SIGNS: [u32; 5] = ['.' as u32, '/' as u32, '*' as u32, '-' as u32, '+' as u32];
    const PAD_MOVES: [u32; 10] =
        [KEY_LEFT, KEY_RIGHT, KEY_UP, KEY_DOWN, KEY_PAGE_UP, KEY_PAGE_DOWN, KEY_HOME, KEY_END, KEY_INSERT, KEY_DELETE];
    Some(match code {
        57399..=57408 => code - 57399 + u32::from('0'),
        57409..=57413 => PAD_SIGNS[(code - 57409) as usize],
        57414 => KEY_ENTER,
        57415 => '='.into(),
        57416 => ','.into(),
        57417..=57426 => PAD_MOVES[(code - 57417) as usize],
        KEY_INSERT..=KEY_END | KEY_F1..KEY_F13 => code,
        57344..=63743 => return None,
        _ => code,
    })
}

fn legacy_code(fin: u8, n: u32) -> Option<u32> {
    match fin {
        b'Z' => Some(KEY_TAB),
        b'~' => Some(match n {
            1 | 7 => KEY_HOME,
            2 => KEY_INSERT,
            3 => KEY_DELETE,
            4 | 8 => KEY_END,
            5 => KEY_PAGE_UP,
            6 => KEY_PAGE_DOWN,
            // The numbers skip 16 and 22.
            11..=15 => KEY_F1 + n - 11,
            17..=21 => KEY_F1 + n - 12,
            23 | 24 => KEY_F1 + n - 13,
            _ => return None,
        }),
        _ => letter_code(fin),
    }
}

fn sgr_mouse(p: Params<'_>, release: bool) -> Input {
    let b = p.get(0, 0);
    let x = p.get(1, 1).saturating_sub(1);
    let y = p.get(2, 1).saturating_sub(1);
    let mut mods = 0;
    for (bit, modifier) in [(4, MOD_SHIFT), (8, MOD_ALT), (16, MOD_CTRL)] {
        if b & bit != 0 {
            mods |= modifier;
        }
    }
    let button = (b & 3) as u8;
    if b & 64 != 0 {
        let (dx, dy) = match button {
            0 => (0, -WHEEL_STEP),
            1 => (0, WHEEL_STEP),
            2 => (-WHEEL_STEP, 0),
            _ => (WHEEL_STEP, 0),
        };
        return Input::Wheel { x, y, dx, dy, mods, pixels: false };
    }
    let kind = match (b & 32 != 0, button) {
        (true, 3) => MouseKind::Move,
        (true, _) => MouseKind::Drag,
        (false, _) if release => MouseKind::Release,
        (false, _) => MouseKind::Press,
    };
    Input::Mouse { kind, button: if button == 3 { 0 } else { button }, x, y, mods, pixels: false }
}

/// ESC [ 200 ~ text ESC [ 201 ~, where the text starts at `start`.
fn paste(buf: &[u8], start: usize, out: &mut Vec<Input>) -> Option<usize> {
    let len = paste_end(&buf[start..])?;
    out.push(pasted(&buf[start..start + len]));
    Some(start + len + PASTE_END.len())
}

fn paste_end(text: &[u8]) -> Option<usize> {
    text.windows(PASTE_END.len()).position(|w| w == PASTE_END)
}

fn pasted(text: &[u8]) -> Input {
    Input::Paste { text: String::from_utf8_lossy(&text[..text.len().min(PASTE_MAX)]).into_owned() }
}

/// Whether what is left of the input is a paste whose end has not come.
fn in_paste(left: &[u8]) -> bool {
    left.starts_with(PASTE_START)
}

/// Drops what is too much of a paste whose end has not come, but for the last bytes, which may start that end.
pub fn shorten_paste(left: &mut Vec<u8>) {
    let most = PASTE_START.len() + PASTE_MAX;
    let keep = PASTE_END.len() - 1;
    if in_paste(left) && left.len() > most + keep {
        left.drain(most..left.len() - keep);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum StringSeq {
    Osc,
    Apc,
    Dcs,
}

impl StringSeq {
    /// Whether an answer of the terminal can start with `c`. If not, the two bytes before it were alt with a key.
    fn starts_with(self, c: u8) -> bool {
        match self {
            StringSeq::Osc => c.is_ascii_digit(),
            StringSeq::Apc => c == b'G',
            StringSeq::Dcs => matches!(c, b'0'..=b'9' | b'>' | b'!'),
        }
    }
}

/// OSC, APC and DCS: up to ST (ESC \) or, for OSC, BEL. Any other control byte ends it unheard and counts itself.
fn string_seq(buf: &[u8], kind: StringSeq, out: &mut Vec<Input>) -> Option<usize> {
    if !kind.starts_with(*buf.get(2)?) {
        return alt_key(buf, out);
    }
    for (i, c) in buf.iter().enumerate().skip(2) {
        let used = match c {
            0x07 if kind == StringSeq::Osc => i + 1,
            0x1b if *buf.get(i + 1)? == b'\\' => i + 2,
            0..0x20 => return Some(i),
            _ => continue,
        };
        match kind {
            StringSeq::Osc => osc(&buf[2..i], out),
            StringSeq::Apc => apc(&buf[2..i], out),
            StringSeq::Dcs => {}
        }
        return Some(used);
    }
    (buf.len() > STRING_MAX).then_some(buf.len())
}

fn osc(body: &[u8], out: &mut Vec<Input>) {
    let s = String::from_utf8_lossy(body);
    if let Some(color) = s.strip_prefix("10;") {
        out.extend(rgb_of(color).map(|rgb| Input::Foreground { rgb }));
    } else if let Some(color) = s.strip_prefix("11;") {
        out.extend(rgb_of(color).map(|rgb| Input::Background { rgb }));
    } else if let Some((index, color)) = s.strip_prefix("4;").and_then(|rest| rest.split_once(';'))
        && let Ok(index) = index.parse::<u64>()
    {
        out.extend(rgb_of(color).map(|rgb| Input::Palette { index: index as u32, rgb }));
    }
}

/// `rgb:rrrr/gggg/bbbb` (1 to 4 hex digits a channel) or `#rrggbb`.
pub fn rgb_of(s: &str) -> Option<Rgb> {
    if let Some(digits) = s.strip_prefix('#')
        && digits.len() == 6
    {
        return hex_value(digits).map(Rgb);
    }
    let mut channels = s.strip_prefix("rgb:")?.split('/');
    let mut rgb = 0;
    for _ in 0..3 {
        rgb = rgb << 8 | channel(channels.next()?)?;
    }
    channels.next().is_none().then_some(Rgb(rgb))
}

/// 1 to 4 hex digits, scaled to 0..=255.
fn channel(digits: &str) -> Option<u32> {
    if digits.is_empty() || digits.len() > 4 {
        return None;
    }
    let max = (1 << (4 * digits.len())) - 1;
    Some((hex_value(digits)? * 255 + max / 2) / max)
}

/// The value of at most eight hex digits.
fn hex_value(digits: &str) -> Option<u32> {
    digits.chars().try_fold(0, |v, c| Some(v << 4 | c.to_digit(16)?))
}

/// `G i=<id>,…;OK` or an error text.
fn apc(body: &[u8], out: &mut Vec<Input>) {
    let Some(reply) = body.strip_prefix(b"G").filter(|reply| !reply.is_empty()) else { return };
    let s = String::from_utf8_lossy(reply);
    let (keys, msg) = s.split_once(';').unwrap_or((&s, ""));
    let id =
        keys.split(',').rev().find_map(|kv| kv.strip_prefix("i=")).and_then(|id| id.parse::<u64>().ok()).unwrap_or(0);
    out.push(Input::ImageReply { id: ImageId(id as u32), ok: msg == "OK" });
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    /// Decodes `s` as one read and answers the inputs and the bytes used.
    fn decoded(s: &[u8], quiet: Quiet) -> (Vec<Input>, usize) {
        let mut out = Vec::new();
        let used = decode_input(s, &mut out, quiet);
        (out, used)
    }

    /// Decodes `reads` as Terminal::decode does: what came, then what was left of it with the next read. Answers the
    /// inputs and the bytes left at the end.
    fn decoded_in_reads<'a>(reads: impl IntoIterator<Item = &'a [u8]>) -> (Vec<Input>, Vec<u8>) {
        let (mut buf, mut out) = (Vec::new(), Vec::new());
        for read in reads {
            buf.extend_from_slice(read);
            let used = decode_input(&buf, &mut out, Quiet::No);
            buf.drain(..used);
        }
        (out, buf)
    }

    fn key(code: u32, mods: u8, kind: KeyKind, text: &str) -> Input {
        Input::Key { code, mods, kind, text: text.to_owned() }
    }

    fn mouse(kind: MouseKind, x: u32, y: u32, mods: u8) -> Input {
        Input::Mouse { kind, button: 0, x, y, mods, pixels: false }
    }

    #[test]
    fn kitty_keys_with_event_types_and_text() {
        let s = b"\x1b[113u\x1b[111;5u\x1b[113;1:3u\x1b[97;2;65u\x1b[1;3D\x1b[57350;1:2u";
        let (out, used) = decoded(s, Quiet::No);
        assert_eq!(used, 52);
        assert_eq!(
            out,
            [
                key(113, 0, KeyKind::Press, ""),
                key(111, 4, KeyKind::Press, ""),
                key(113, 0, KeyKind::Release, ""),
                key(97, 1, KeyKind::Press, "A"),
                key(57350, 2, KeyKind::Press, ""),
                key(57350, 0, KeyKind::Repeat, ""),
            ]
        );
    }

    #[test]
    fn legacy_bytes() {
        let (out, used) = decoded("q\u{3}Qé\r".as_bytes(), Quiet::No);
        assert_eq!(used, 6);
        assert_eq!(
            out,
            [
                key(113, 0, KeyKind::Press, "q"),
                key(99, 4, KeyKind::Press, ""),
                key(113, 1, KeyKind::Press, "Q"),
                key(0xe9, 0, KeyKind::Press, "é"),
                key(13, 0, KeyKind::Press, ""),
            ]
        );
    }

    #[test]
    fn a_cut_sequence_waits_and_a_lone_esc_is_escape_when_nothing_follows() {
        assert_eq!(decoded(b"a\x1b[11", Quiet::No), (vec![key(97, 0, KeyKind::Press, "a")], 1));
        assert_eq!(decoded(b"\x1b", Quiet::No), (vec![], 0));
        assert_eq!(decoded(b"\x1b", Quiet::Short), (vec![key(27, 0, KeyKind::Press, "")], 1));
    }

    fn typed(c: char) -> Input {
        key(c.into(), 0, KeyKind::Press, c.encode_utf8(&mut [0; 4]))
    }

    fn alt(code: u32) -> Input {
        key(code, MOD_ALT, KeyKind::Press, "")
    }

    #[test]
    fn a_second_esc_before_a_key_is_alt() {
        assert_eq!(decoded(b"\x1b\x1b[A", Quiet::No), (vec![alt(KEY_UP)], 4));
        assert_eq!(decoded(b"\x1b\x1b[1;5D", Quiet::No).0, [key(KEY_LEFT, MOD_ALT | MOD_CTRL, KeyKind::Press, "")]);
        assert_eq!(decoded(b"\x1b\x1bOB", Quiet::No).0, [alt(KEY_DOWN)]);
        assert_eq!(decoded(b"\x1b\x1b[", Quiet::No), (vec![], 0));
        assert_eq!(decoded(b"\x1b\x1b", Quiet::Short), (vec![alt(KEY_ESCAPE)], 2));
        let escape = key(KEY_ESCAPE, 0, KeyKind::Press, "");
        // Escape just before something the terminal sent by itself.
        assert_eq!(decoded(b"\x1b\x1b[I", Quiet::No).0, [escape.clone(), Input::Focus { gained: true }]);
        let reply = Input::ImageReply { id: ImageId(9), ok: true };
        assert_eq!(decoded(b"\x1b\x1b_Gi=9;OK\x1b\\", Quiet::No).0, [escape, reply]);
    }

    #[test]
    fn alt_with_a_key_that_could_start_a_sequence_takes_no_other_key_along() {
        for (c, mods) in [('[', 0), (']', 0), ('_', 0), ('P', MOD_SHIFT), ('O', MOD_SHIFT)] {
            let pressed = [0x1b, c as u8];
            let alt = key(c.to_ascii_lowercase().into(), MOD_ALT | mods, KeyKind::Press, "");
            assert_eq!(decoded(&pressed, Quiet::No), (vec![], 0), "alt+{c}");
            assert_eq!(decoded(&pressed, Quiet::Short), (vec![alt.clone()], 2), "alt+{c}");
            // Enter and the arrow are in no reply of a terminal.
            assert_eq!(
                decoded(&[&pressed, b"\r\x1b[A".as_slice()].concat(), Quiet::No).0,
                [alt.clone(), key(KEY_ENTER, 0, KeyKind::Press, ""), key(KEY_UP, 0, KeyKind::Press, "")],
                "alt+{c}"
            );
            if c != '[' {
                assert_eq!(decoded(&[&pressed, b"q".as_slice()].concat(), Quiet::No).0, [alt, typed('q')], "alt+{c}");
            }
        }
    }

    #[test]
    fn a_sequence_that_another_one_or_a_control_key_cuts_short_is_dropped() {
        let up = key(KEY_UP, 0, KeyKind::Press, "");
        let ctrl_c = key('c'.into(), MOD_CTRL, KeyKind::Press, "");
        for cut in ["\x1b[1;", "\x1b]11;rgb", "\x1b_Gi=9", "\x1bP1+r"] {
            assert_eq!(
                decoded(format!("{cut}\x1b[A\x03").as_bytes(), Quiet::No).0,
                [up.clone(), ctrl_c.clone()],
                "{cut:?}"
            );
            assert_eq!(decoded(cut.as_bytes(), Quiet::Short), (vec![], 0), "{cut:?}");
            assert_eq!(decoded(cut.as_bytes(), Quiet::Long), (vec![], cut.len()), "{cut:?}");
        }
    }

    #[test]
    fn a_character_cut_short_takes_no_other_byte_along() {
        assert_eq!(decoded(b"\xe2\x82a", Quiet::No), (vec![typed('a')], 3));
        assert_eq!(decoded(b"\xe2a\x82b\xff", Quiet::No), (vec![typed('a'), typed('b')], 5));
        assert_eq!(decoded(b"\x1b\xc3z", Quiet::No).0, [typed('z')]);
        assert_eq!(decoded(b"\xe2\x82", Quiet::No), (vec![], 0));
        assert_eq!(decoded(b"\xe2\x82", Quiet::Short), (vec![], 2));
        assert_eq!(decoded("\x1bé€".as_bytes(), Quiet::No).0, [alt('é'.into()), typed('€')]);
    }

    #[test]
    fn a_paste_without_an_end_goes_through_when_nothing_more_comes() {
        let cut = b"\x1b[200~ab";
        assert_eq!(decoded(cut, Quiet::No), (vec![], 0));
        assert_eq!(decoded(cut, Quiet::Short), (vec![], 0));
        assert_eq!(decoded(cut, Quiet::Long), (vec![Input::Paste { text: "ab".to_owned() }], cut.len()));
    }

    #[test]
    fn of_a_paste_that_is_too_long_the_start_is_kept_and_nothing_is_typed() {
        let mut buf = PASTE_START.to_vec();
        let mut out = Vec::new();
        for _ in 0..40 {
            buf.extend_from_slice(&[b'q'; 65536]);
            assert_eq!(decode_input(&buf, &mut out, Quiet::No), 0);
            shorten_paste(&mut buf);
            assert!(buf.len() < PASTE_MAX + 100, "{}", buf.len());
        }
        for end in [b"q\x1b[20".as_slice(), b"1~x"] {
            buf.extend_from_slice(end);
            let used = decode_input(&buf, &mut out, Quiet::No);
            buf.drain(..used);
            shorten_paste(&mut buf);
        }
        assert_eq!(out, [Input::Paste { text: "q".repeat(PASTE_MAX) }, typed('x')]);
    }

    #[test]
    fn the_number_pad() {
        let digits = (0..10).map(|n| (57399 + n, u32::from('0') + n));
        let signs = ".\u{2f}*-+".chars().zip(57409..).map(|(c, code)| (code, u32::from(c)));
        let moves = [
            KEY_LEFT,
            KEY_RIGHT,
            KEY_UP,
            KEY_DOWN,
            KEY_PAGE_UP,
            KEY_PAGE_DOWN,
            KEY_HOME,
            KEY_END,
            KEY_INSERT,
            KEY_DELETE,
        ];
        let rest = [(57414, KEY_ENTER), (57415, '='.into()), (57416, ','.into())];
        for (sent, code) in digits.chain(signs).chain(rest).chain((57417..).zip(moves)) {
            // With num lock on, which is no modifier here.
            assert_eq!(
                decoded(format!("\x1b[{sent};129u").as_bytes(), Quiet::No).0,
                [key(code, 0, KeyKind::Press, "")]
            );
        }
    }

    #[test]
    fn a_key_the_page_has_no_use_for_types_nothing() {
        // Caps lock, F13, volume up.
        assert_eq!(decoded(b"\x1b[57358u\x1b[57376u\x1b[57439u", Quiet::No).0, []);
    }

    #[test]
    fn sgr_mouse_and_wheel() {
        let s = b"\x1b[<0;10;20M\x1b[<0;10;20m\x1b[<35;5;6M\x1b[<32;7;8M\x1b[<65;3;4M\x1b[<64;3;4M\x1b[<20;1;1M";
        let wheel = |dy| Input::Wheel { x: 2, y: 3, dx: 0, dy, mods: 0, pixels: false };
        assert_eq!(
            decoded(s, Quiet::No).0,
            [
                mouse(MouseKind::Press, 9, 19, 0),
                mouse(MouseKind::Release, 9, 19, 0),
                mouse(MouseKind::Move, 4, 5, 0),
                mouse(MouseKind::Drag, 6, 7, 0),
                wheel(40),
                wheel(-40),
                mouse(MouseKind::Press, 0, 0, 5),
            ]
        );
    }

    #[test]
    fn replies_colours_sizes_modes_graphics_da1_focus_paste() {
        let s = b"\x1b]11;rgb:0d0d/1111/1717\x1b\\\x1b]10;rgb:e6/ed/f3\x07\x1b]4;3;rgb:cdcd/cdcd/0000\x1b\\\x1b_Gi=4207;OK\x1b\\\x1b_Gi=9;ENOENT:x\x1b\\\x1b[?2031;2$y\x1b[48;40;100;1600;1800t\x1b[6;32;16t\x1b[?997;1n\x1b[?62;22c\x1b[I\x1b[200~a\nb\x1b[201~";
        let (out, used) = decoded(s, Quiet::No);
        assert_eq!(used, s.len());
        assert_eq!(
            out,
            [
                Input::Background { rgb: Rgb(0x0d1117) },
                Input::Foreground { rgb: Rgb(0xe6edf3) },
                Input::Palette { index: 3, rgb: Rgb(0xcdcd00) },
                Input::ImageReply { id: ImageId(4207), ok: true },
                Input::ImageReply { id: ImageId(9), ok: false },
                Input::ModeReport { mode: 2031, value: 2 },
                Input::InbandSize { rows: 40, cols: 100, px_h: 1600, px_w: 1800 },
                Input::CellSize { w: 16, h: 32 },
                Input::SchemeChanged { dark: true },
                Input::DeviceAttrs,
                Input::Focus { gained: true },
                Input::Paste { text: "a\nb".to_owned() },
            ]
        );
        assert_eq!(Rgb(0x0d1117).to_string(), "#0d1117");
    }

    /// Rex's answer to the 16 OSC 4 queries and DA1, byte for byte, as one read brought it. Rex did not answer OSC 10
    /// or 11.
    const REX_PALETTE_REPLY: &[u8] = b"\x1b]4;0;rgb:1d1d/1f1f/2121\x1b\\\x1b]4;1;rgb:cccc/6666/6666\x1b\\\x1b]4;2;rgb:b5b5/bdbd/6868\x1b\\\x1b]4;3;rgb:f0f0/c6c6/7474\x1b\\\x1b]4;4;rgb:8181/a2a2/bebe\x1b\\\x1b]4;5;rgb:b2b2/9494/bbbb\x1b\\\x1b]4;6;rgb:8a8a/bebe/b7b7\x1b\\\x1b]4;7;rgb:c5c5/c8c8/c6c6\x1b\\\x1b]4;8;rgb:6666/6666/6666\x1b\\\x1b]4;9;rgb:d5d5/4e4e/5353\x1b\\\x1b]4;10;rgb:b9b9/caca/4a4a\x1b\\\x1b]4;11;rgb:e7e7/c5c5/4747\x1b\\\x1b]4;12;rgb:7a7a/a6a6/dada\x1b\\\x1b]4;13;rgb:c3c3/9797/d8d8\x1b\\\x1b]4;14;rgb:7070/c0c0/b1b1\x1b\\\x1b]4;15;rgb:eaea/eaea/eaea\x1b\\\x1b[?62;22c";

    /// The palette entries in `inputs`, by index; none where none came.
    fn palette_of(inputs: &[Input]) -> [Option<Rgb>; 16] {
        let mut palette = [None; 16];
        for input in inputs {
            if let Input::Palette { index, rgb } = input {
                palette[*index as usize] = Some(*rgb);
            }
        }
        palette
    }

    #[test]
    fn rexs_palette_reply_whole_and_cut_into_two_reads_at_every_byte() {
        let (whole, used) = decoded(REX_PALETTE_REPLY, Quiet::No);
        assert_eq!(used, REX_PALETTE_REPLY.len());
        let palette = palette_of(&whole);
        assert_eq!(palette[12], Some(Rgb(0x7aa6da)));
        assert_eq!(palette[4], Some(Rgb(0x81a2be)));
        assert_eq!(palette[0], Some(Rgb(0x1d1f21)));
        assert_eq!(palette[15], Some(Rgb(0xeaeaea)));
        assert_eq!(whole.len(), 17);
        for cut in 1..REX_PALETTE_REPLY.len() {
            let (head, tail) = REX_PALETTE_REPLY.split_at(cut);
            assert_eq!(decoded_in_reads([head, tail]), (whole.clone(), vec![]), "cut at {cut}");
        }
    }

    #[test]
    fn rexs_reply_in_a_themed_block_in_the_four_reads_it_came_in() {
        let reads: [&[u8]; 4] = [
            b"\x1b]10;rgb:b4b4/b4b4/b4b4\x07\x1b]11;rgb:1313/1313/1313\x07\x1b]4;0;rgb:1d1d/1f1f/2121\x1b\\\x1b]4;4;rgb:7070/7070/7070\x1b\\",
            b"\x1b]4;9;rgb:d5d5/4e4e/5353\x1b\\\x1b]4;11;rgb:e7e7/c5c5/4747\x1b\\",
            b"\x1b]4;12;rgb:b4b4/b4b4/b4b4\x1b\\\x1b]4;15;rgb:eaea/eaea/eaea\x1b\\",
            b"\x1b[?62;22c",
        ];
        let (inputs, left) = decoded_in_reads(reads);
        assert_eq!(left, b"");
        assert_eq!(inputs[0], Input::Foreground { rgb: Rgb(0xb4b4b4) });
        assert_eq!(inputs[1], Input::Background { rgb: Rgb(0x131313) });
        let palette = palette_of(&inputs);
        assert_eq!(palette[12], Some(Rgb(0xb4b4b4)));
        assert_eq!(palette[4], Some(Rgb(0x707070)));
        assert_eq!(inputs.last(), Some(&Input::DeviceAttrs));
    }

    #[test]
    fn a_sequence_without_an_end_is_dropped_at_its_limit() {
        let csi = |digits| [b"\x1b[".as_slice(), &vec![b'1'; digits]].concat();
        assert_eq!(decoded(&csi(4094), Quiet::No), (vec![], 0));
        assert_eq!(decoded(&csi(4095), Quiet::No), (vec![], 4097));
        let osc = |len| [b"\x1b]".as_slice(), &vec![b'1'; len]].concat();
        assert_eq!(decoded(&osc(65534), Quiet::No), (vec![], 0));
        assert_eq!(decoded(&osc(65535), Quiet::No), (vec![], 65537));
    }

    /// Input with sequences in it, whole and cut off, between any bytes at all.
    fn input_bytes() -> impl Strategy<Value = Vec<u8>> {
        let sequence = prop_oneof![
            "\x1b\\[[<?>=]?[0-9:;]{0,12}[ $]?[A-Za-z~]",
            "\x1b\\[<[0-9]{1,3};[0-9]{1,4};[0-9]{1,4}[Mm]",
            "\x1b\\[200~[a-zé\x1b\\[]{0,6}(\x1b\\[201~)?",
            "\x1b\\](10|11|4;[0-9]{1,3});(rgb:[0-9a-fA-F]{1,5}(/[0-9a-f]{1,5}){1,3}|#[0-9a-f]{5,7})(\x07|\x1b\\\\)?",
            "\x1b_G([a-z]=[+0-9]{0,5},?){0,3}(;OK|;E)?(\x1b\\\\)?",
            "\x1b[O\\[\\]_P]?",
            "\\PC{0,3}",
        ];
        let piece = prop_oneof![
            4 => sequence.prop_map(String::into_bytes),
            1 => proptest::collection::vec(any::<u8>(), 0..6),
        ];
        proptest::collection::vec(piece, 0..8).prop_map(|pieces| pieces.concat())
    }

    fn quiet() -> impl Strategy<Value = Quiet> {
        prop_oneof![Just(Quiet::No), Just(Quiet::Short), Just(Quiet::Long)]
    }

    proptest! {
        #[test]
        fn input_cut_in_two_decodes_as_in_one_read(bytes in input_bytes(), cut in any::<prop::sample::Index>()) {
            let (whole, used) = decoded(&bytes, Quiet::No);
            let (head, tail) = bytes.split_at(cut.index(bytes.len() + 1));
            prop_assert_eq!(decoded_in_reads([head, tail]), (whole, bytes[used..].to_vec()));
        }

        #[test]
        fn any_bytes_decode(bytes in proptest::collection::vec(any::<u8>(), 0..200), quiet in quiet()) {
            prop_assert!(decoded(&bytes, quiet).1 <= bytes.len());
        }

        #[test]
        fn any_bytes_after_the_start_of_a_sequence_decode(
            lead in "\x1b(\\[[<?]?|\\]|_G|P|O|\\[200~)",
            bytes in proptest::collection::vec(any::<u8>(), 0..60),
            quiet in quiet(),
        ) {
            let bytes = [lead.as_bytes(), &bytes].concat();
            prop_assert!(decoded(&bytes, quiet).1 <= bytes.len());
        }
    }
}
