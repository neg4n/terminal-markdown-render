//! Decoding what the terminal sends: Kitty CSI-u keys and legacy keys, SGR mouse in cells or pixels, focus, bracketed
//! paste, in-band resize, colour reports, mode reports, and Kitty graphics replies. Pure: bytes in, inputs out.

#![expect(clippy::ptr_arg, unused_variables, reason = "not ported yet")]

use super::keys::KeyKind;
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

/// Decodes complete sequences from `buf` into `out` and answers how many bytes it used. A sequence cut off at the end
/// is left for the next read, unless `settled` (nothing more came in time), when a lone ESC is the escape key.
pub fn decode_input(buf: &[u8], out: &mut Vec<Input>, settled: bool) -> usize {
    todo!("input.blood decode_input")
}

/// `rgb:rrrr/gggg/bbbb` (1 to 4 hex digits a channel) or `#rrggbb`.
pub fn rgb_of(s: &str) -> Option<Rgb> {
    todo!("input.blood rgb_of")
}
