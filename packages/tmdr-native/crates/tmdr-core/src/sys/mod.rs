//! What the program needs of the world outside it, as traits: tmdr-sys and the binary implement them on the real
//! system, and the tests put a simulated one in their place.

#[cfg(test)]
pub mod fake;
pub mod plat;
pub mod web;

pub use plat::{Errno, Fd, FileStat, OwnedSlot, Plat, Winsize};
pub use web::{
    CallId, Eval, FrameInfo, KeyInput, NavId, NavKind, Peek, PeekFailed, PeekShot, PointerInput, PointerKind, Rect,
    RequestId, Role, SnapshotFailed, TaskId, Token, ViewId, ViewSize, Web, WebEvent, WebStartFailed, World,
};

/// Everything outside the program. Copied freely: it only borrows.
#[derive(Clone, Copy)]
pub struct Sys<'a> {
    pub web: &'a dyn Web,
    pub plat: &'a dyn Plat,
    pub assets: &'a dyn Assets,
    pub env: &'a dyn Env,
    pub process: &'a dyn Process,
    pub stdio: &'a dyn Stdio,
}

/// A file the binary carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asset {
    EngineJs,
    PageJs,
    LexerJs,
    MermaidJs,
    EngineHtml,
    Skill,
    Protocol,
    GhosttyScript,
    ItermList,
    ItermSplit,
}

impl Asset {
    /// The files `tmdr --asset N` prints, in the order of their numbers.
    pub const PRINTED: [Asset; 7] = [
        Asset::EngineJs,
        Asset::PageJs,
        Asset::LexerJs,
        Asset::MermaidJs,
        Asset::EngineHtml,
        Asset::Skill,
        Asset::Protocol,
    ];
}

/// The files the program carries. All of them are UTF-8 text.
pub trait Assets {
    fn text(&self, asset: Asset) -> &'static str;
}

/// The process's environment.
pub trait Env {
    /// None too for a value that is not UTF-8.
    fn var(&self, name: &str) -> Option<String>;
    /// All of it; what is not UTF-8 reads with U+FFFD.
    fn vars(&self) -> Vec<(String, String)>;

    /// A variable that is set and not empty.
    fn var_non_empty(&self, name: &str) -> Option<String> {
        self.var(name).filter(|v| !v.is_empty())
    }
}

/// Standard output and error, as text.
pub trait Stdio {
    /// Writes to stdout; a closed stdout is not this program's failure.
    fn print_out(&self, text: &str);
    /// Writes a line to stderr.
    fn print_err(&self, line: &str);
}

/// How a program that ran ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Exit {
    Code(i32),
    Signal(i32),
}

/// One run of another program.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Output {
    pub exit: Exit,
    pub stdout: String,
    pub stderr: String,
}

/// Other programs, and this one's own file.
pub trait Process {
    /// Runs `bin` (looked up on PATH) with `input` on its stdin, which is empty when there is none, until it exits:
    /// what a program it left behind writes later is not waited for. After `timeout_ms` it is killed, and the error is
    /// `ErrorKind::TimedOut`. It stays in this process group, as Node's execFile leaves it: `kitten @` without a socket
    /// talks to kitty over /dev/tty, and the system stops a process that changes the terminal's mode from another
    /// group.
    fn run(&self, bin: &str, args: &[&str], input: Option<&str>, timeout_ms: u32) -> std::io::Result<Output>;
    fn self_path(&self) -> std::io::Result<String>;
}
