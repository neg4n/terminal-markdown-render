//! The terminal: its session, what it sends, and the keys that are not the page's.

pub mod input;
pub mod keys;
pub mod session;

use std::fmt;

/// An image in the terminal, or a query about one: what a graphics reply names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ImageId(pub u32);

impl fmt::Display for ImageId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

/// How image bytes reach the terminal: shared memory, a temp file, or the escape codes themselves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Medium {
    Shm,
    File,
    Direct,
}

/// 0xRRGGBB. Displays as `#rrggbb` (hex_color).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgb(pub u32);

impl fmt::Display for Rgb {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "#{:06x}", self.0)
    }
}
