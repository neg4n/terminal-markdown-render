//! shim/plat.h: the tty, files, sockets, the clipboard, watches, signals and the crash reset.

use std::borrow::Cow;

use super::web::Token;

/// An error number, in macOS's numbers on every system (plat.h). Displays as Node's text for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, thiserror::Error)]
#[error("{}", self.text())]
pub struct Errno(pub i32);

impl Errno {
    pub const EINTR: Errno = Errno(4);
    pub const ERANGE: Errno = Errno(34);
    pub const EAGAIN: Errno = Errno(35);

    /// The Node error code.
    pub fn code(self) -> Cow<'static, str> {
        Cow::Borrowed(match self.0 {
            1 => "EPERM",
            2 => "ENOENT",
            5 => "EIO",
            9 => "EBADF",
            13 => "EACCES",
            17 => "EEXIST",
            20 => "ENOTDIR",
            21 => "EISDIR",
            22 => "EINVAL",
            28 => "ENOSPC",
            30 => "EROFS",
            35 => "EAGAIN",
            48 => "EADDRINUSE",
            62 => "ELOOP",
            63 => "ENAMETOOLONG",
            66 => "ENOTEMPTY",
            other => return Cow::Owned(format!("E{other}")),
        })
    }

    /// Node's text, as in `ENOENT: no such file or directory, stat '/x'`.
    pub fn text(self) -> &'static str {
        match self.0 {
            1 => "operation not permitted",
            2 => "no such file or directory",
            5 => "i/o error",
            13 => "permission denied",
            17 => "file already exists",
            20 => "not a directory",
            21 => "illegal operation on a directory",
            22 => "invalid argument",
            48 => "address already in use",
            62 => "too many symbolic links encountered",
            63 => "name too long",
            66 => "directory not empty",
            _ => "unknown error",
        }
    }
}

/// An open file descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Fd(pub i32);

impl Fd {
    pub const STDIN: Fd = Fd(0);
    pub const STDOUT: Fd = Fd(1);
}

/// The signals the runtime watches; the token of a signal's events is its number.
pub const SIGHUP: i32 = 1;
pub const SIGINT: i32 = 2;
pub const SIGTERM: i32 = 15;
pub const SIGWINCH: i32 = 28;

/// What stat(2) says about a file (PlatStat).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FileStat {
    pub dev: u64,
    pub ino: u64,
    pub mode: u32,
    pub nlink: u32,
    pub uid: u32,
    pub gid: u32,
    pub size: u64,
    pub mtime_ms: f64,
    pub ctime_ms: f64,
    pub birthtime_ms: f64,
}

/// A terminal's size in cells and in pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Winsize {
    pub cols: u32,
    pub rows: u32,
    pub px_w: u32,
    pub px_h: u32,
}

/// The crash handler's slots (plat_crash_owned) for objects made for the terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OwnedSlot {
    /// The presenter's two uploads.
    Sent = 0,
    Taken = 1,
    /// The terminal's two probes.
    ProbeShm = 2,
    ProbeFile = 3,
    /// The strips taken ahead.
    AheadSent = 4,
    AheadTaken = 5,
}

/// The operating system, as the runtime uses it.
pub trait Plat {
    // ---- desktop
    fn clipboard_write(&self, text: &str) -> Result<(), Errno>;
    fn open_url(&self, url: &str) -> Result<(), Errno>;
    fn reveal(&self, path: &str) -> Result<(), Errno>;
    /// The backing scale of the display under the terminal, which has this size; below 0.5 when nobody knows.
    fn display_scale(&self, terminal: Winsize) -> f64;
    /// Makes the POSIX shared memory object `name` with `data`.
    fn shm_put(&self, name: &str, data: &[u8]) -> Result<(), Errno>;
    fn shm_unlink(&self, name: &str) -> Result<(), Errno>;
    /// Writes `data` to a new file that a terminal may delete, and answers its path.
    fn temp_put(&self, data: &[u8]) -> Result<String, Errno>;

    // ---- watches: their events come through `Web::next_event`
    fn watch_path(&self, path: &str, token: Token) -> Result<(), Errno>;
    fn unwatch_path(&self, token: Token);
    /// Events of the signal carry its number as their token.
    fn watch_signal(&self, signo: i32) -> Result<(), Errno>;

    // ---- the tty
    /// Opens /dev/tty, non-blocking.
    fn tty_open(&self) -> Result<Fd, Errno>;
    /// Keeps the tty's settings, then sets raw mode.
    fn tty_raw(&self, fd: Fd) -> Result<(), Errno>;
    fn tty_restore(&self, fd: Fd);
    fn tty_size(&self, fd: Fd) -> Result<Winsize, Errno>;
    fn isatty(&self, fd: Fd) -> bool;
    /// What a crash writes to `fd` from now on.
    fn crash_reset(&self, fd: Fd, reset: &str);
    /// The shared memory object (`shm`) or file that a crash removes; an empty name empties the slot.
    fn crash_owned(&self, slot: OwnedSlot, shm: bool, name: &str);
    /// Drops what the terminal has not read.
    fn tty_drop_output(&self, fd: Fd);
    /// In raw mode, writes `query` to `output` and reads `input` until a reply ends in `end` or the time is up.
    fn tty_ask(&self, input: Fd, output: Fd, query: &str, end: u8, timeout_ms: u32) -> Result<Vec<u8>, Errno>;

    // ---- file descriptors
    /// The bytes read, 0 at the end.
    fn read(&self, fd: Fd, buf: &mut [u8]) -> Result<usize, Errno>;
    /// The bytes that went out.
    fn write(&self, fd: Fd, bytes: &[u8]) -> Result<usize, Errno>;
    /// Writes everything, waiting for room.
    fn write_all(&self, fd: Fd, bytes: &[u8]) -> Result<(), Errno>;
    /// The signal that made a write give up waiting.
    fn write_ended_by(&self) -> Option<i32>;
    fn close(&self, fd: Fd);

    // ---- files
    fn stat(&self, path: &str, follow: bool) -> Result<FileStat, Errno>;
    fn realpath(&self, path: &str) -> Result<String, Errno>;
    fn readdir(&self, path: &str) -> Result<Vec<String>, Errno>;
    fn mkdir_all(&self, path: &str, mode: u32) -> Result<(), Errno>;
    fn unlink(&self, path: &str) -> Result<(), Errno>;
    fn rmdir(&self, path: &str) -> Result<(), Errno>;
    /// Whether access(2) lets this process execute `path`.
    fn executable(&self, path: &str) -> bool;
    /// Makes a directory named `prefix` and six more characters, and answers its path.
    fn mkdtemp(&self, prefix: &str) -> Result<String, Errno>;
    /// Writes `data` to `path`, made or emptied first.
    fn write_path(&self, path: &str, data: &[u8]) -> Result<(), Errno>;
    /// Opens `path` for appending, emptied first.
    fn log_open(&self, path: &str) -> Option<Fd>;

    // ---- Unix sockets, all non-blocking
    fn unix_listen(&self, path: &str) -> Result<Fd, Errno>;
    fn unix_accept(&self, fd: Fd) -> Result<Fd, Errno>;
    fn unix_connect(&self, path: &str) -> Result<Fd, Errno>;

    // ---- processes
    fn pid(&self) -> i32;
    fn ppid(&self) -> i32;
    fn alive(&self, pid: i32) -> bool;
    fn hostname(&self) -> Result<String, Errno>;
    fn sleep_ms(&self, ms: u32);
    /// This thread's CPU time.
    fn cpu_ms(&self) -> f64;

    // ---- frames
    /// The hash of each row of a `w` pixels wide RGBA image into `out`, from row 0; 0 past its end.
    fn row_hashes(&self, rgba: &[u8], w: u32, out: &mut [u64]);
    /// The same, and into `masked` the hashes without the columns [x0, x1).
    fn row_hashes_split(&self, rgba: &[u8], w: u32, x0: u32, x1: u32, out: &mut [u64], masked: &mut [u64]);
}

#[cfg(test)]
mod tests {
    use super::Errno;

    #[test]
    fn nodes_names_and_texts() {
        assert_eq!(Errno(2).code(), "ENOENT");
        assert_eq!(Errno(2).to_string(), "no such file or directory");
        assert_eq!(Errno(99).code(), "E99");
        assert_eq!(Errno(99).to_string(), "unknown error");
    }
}
