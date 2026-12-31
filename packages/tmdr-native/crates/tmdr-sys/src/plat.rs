//! `Plat` on this system, through shim/plat.h.
//!
//! Every call hands the shim pointers with the length of the slice they come from; it reads or writes no further and
//! keeps none of them.

use std::ffi::CString;

use tmdr_core::sys::{Errno, Fd, FileStat, OwnedSlot, Plat, Token, Winsize};

use crate::{MainThread, ffi};

/// The largest list of names `readdir` makes room for.
const READDIR_MAX: usize = 1 << 28;

/// Makes the text of a panic the last thing the terminal shows. The usual message goes to stderr while the terminal
/// still shows the preview's own screen, and is gone with it.
pub fn note_panics() {
    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        usual(panic);
        if let Ok(note) = CString::new(panic.to_string()) {
            // SAFETY: a string that ends in a NUL; the shim copies it.
            unsafe { ffi::plat_crash_note(note.as_ptr()) }
        }
    }));
}

pub struct LivePlat {
    /// The shim keeps the tty's settings and the crash handler's bytes in plain statics.
    _main: MainThread,
}

impl LivePlat {
    pub fn new(main: MainThread) -> LivePlat {
        LivePlat { _main: main }
    }
}

/// 0 or a count, or -errno in macOS's numbers.
fn count(rc: i64) -> Result<usize, Errno> {
    usize::try_from(rc).map_err(|_| Errno(i32::try_from(-rc).unwrap_or(i32::MAX)))
}

fn done(rc: i32) -> Result<(), Errno> {
    count(rc.into()).map(drop)
}

fn fd(rc: i32) -> Result<Fd, Errno> {
    if rc < 0 { Err(Errno(-rc)) } else { Ok(Fd(rc)) }
}

/// The text a call writes into a buffer of `cap` bytes.
fn text(cap: usize, call: impl FnOnce(&mut [u8]) -> i64) -> Result<String, Errno> {
    let mut buf = vec![0; cap];
    let len = count(call(&mut buf))?;
    Ok(String::from_utf8_lossy(&buf[..len]).into_owned())
}

impl Plat for LivePlat {
    fn clipboard_write(&self, text: &str) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_clipboard_write(text.as_ptr(), text.len()) })
    }

    fn open_url(&self, url: &str) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_open_url(url.as_ptr(), url.len()) })
    }

    fn reveal(&self, path: &str) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_reveal(path.as_ptr(), path.len()) })
    }

    fn display_scale(&self, terminal: Winsize) -> f64 {
        // SAFETY: takes numbers; on the main thread, as AppKit wants.
        unsafe { ffi::plat_display_scale(terminal.rows, terminal.px_h) }
    }

    fn shm_put(&self, name: &str, data: &[u8]) -> Result<(), Errno> {
        // SAFETY: two slices' pointers and lengths.
        done(unsafe { ffi::plat_shm_put(name.as_ptr(), name.len(), data.as_ptr(), data.len()) })
    }

    fn shm_unlink(&self, name: &str) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_shm_unlink(name.as_ptr(), name.len()) })
    }

    fn temp_put(&self, data: &[u8]) -> Result<String, Errno> {
        // SAFETY: two slices' pointers and lengths.
        text(1024, |out| unsafe { ffi::plat_temp_put(data.as_ptr(), data.len(), out.as_mut_ptr(), out.len()) }.into())
    }

    fn watch_path(&self, path: &str, token: Token) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_watch_path(path.as_ptr(), path.len(), token.0) })
    }

    fn unwatch_path(&self, token: Token) {
        // SAFETY: takes a number the shim looks up.
        unsafe { ffi::plat_unwatch_path(token.0) }
    }

    fn watch_signal(&self, signo: i32) -> Result<(), Errno> {
        // SAFETY: takes numbers; the shim's handler only queues an event.
        done(unsafe { ffi::plat_watch_signal(signo, signo.cast_unsigned()) })
    }

    fn tty_open(&self) -> Result<Fd, Errno> {
        // SAFETY: takes nothing.
        fd(unsafe { ffi::plat_tty_open() })
    }

    fn tty_raw(&self, fd: Fd) -> Result<(), Errno> {
        // SAFETY: takes a descriptor; the settings it keeps are this thread's to write.
        done(unsafe { ffi::plat_tty_raw(fd.0) })
    }

    fn tty_restore(&self, fd: Fd) {
        // SAFETY: as tty_raw.
        unsafe { ffi::plat_tty_restore(fd.0) }
    }

    fn tty_size(&self, fd: Fd) -> Result<Winsize, Errno> {
        let mut out = ffi::PlatWinsize { cols: 0, rows: 0, px_w: 0, px_h: 0 };
        // SAFETY: `out` is the struct the shim fills.
        done(unsafe { ffi::plat_tty_size(fd.0, &raw mut out) })?;
        Ok(Winsize { cols: out.cols, rows: out.rows, px_w: out.px_w, px_h: out.px_h })
    }

    fn isatty(&self, fd: Fd) -> bool {
        // SAFETY: takes a descriptor.
        unsafe { ffi::plat_isatty(fd.0) == 1 }
    }

    fn crash_reset(&self, fd: Fd, reset: &str) {
        // SAFETY: a slice's pointer and length; the shim copies the bytes before it sets its handlers.
        unsafe { ffi::plat_crash_reset(fd.0, reset.as_ptr(), reset.len()) }
    }

    fn crash_owned(&self, slot: OwnedSlot, shm: bool, name: &str) {
        // SAFETY: a slice's pointer and length; the shim checks the slot and copies the name.
        unsafe { ffi::plat_crash_owned(slot as u32, shm.into(), name.as_ptr(), name.len()) }
    }

    fn tty_drop_output(&self, fd: Fd) {
        // SAFETY: takes a descriptor.
        unsafe { ffi::plat_tty_drop_output(fd.0) }
    }

    fn tty_ask(&self, input: Fd, output: Fd, query: &str, end: u8, timeout_ms: u32) -> Result<Vec<u8>, Errno> {
        let mut out = vec![0; 1024];
        let (from, to) = (query.as_ptr(), out.as_mut_ptr());
        // SAFETY: two slices' pointers and lengths.
        let rc = unsafe { ffi::plat_tty_ask(input.0, output.0, from, query.len(), end, to, out.len(), timeout_ms) };
        out.truncate(count(rc)?);
        Ok(out)
    }

    fn read(&self, fd: Fd, buf: &mut [u8]) -> Result<usize, Errno> {
        // SAFETY: a slice's pointer and length.
        count(unsafe { ffi::plat_read(fd.0, buf.as_mut_ptr(), buf.len()) })
    }

    fn write(&self, fd: Fd, bytes: &[u8]) -> Result<usize, Errno> {
        // SAFETY: a slice's pointer and length.
        count(unsafe { ffi::plat_write(fd.0, bytes.as_ptr(), bytes.len()) })
    }

    fn write_all(&self, fd: Fd, bytes: &[u8]) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_write_all(fd.0, bytes.as_ptr(), bytes.len()) })
    }

    fn write_ended_by(&self) -> Option<i32> {
        // SAFETY: takes nothing.
        let signo = unsafe { ffi::plat_write_ended_by() };
        (signo != 0).then_some(signo)
    }

    fn close(&self, fd: Fd) {
        // SAFETY: takes a descriptor. `Fd`s come from this shim or are the standard ones, never from an `OwnedFd`.
        unsafe { ffi::plat_close(fd.0) }
    }

    fn stat(&self, path: &str, follow: bool) -> Result<FileStat, Errno> {
        let mut out = ffi::PlatStat::default();
        // SAFETY: a slice's pointer and length, and the struct the shim fills.
        done(unsafe { ffi::plat_stat(path.as_ptr(), path.len(), follow.into(), &raw mut out) })?;
        Ok(FileStat {
            dev: out.dev,
            ino: out.ino,
            mode: out.mode,
            nlink: out.nlink,
            uid: out.uid,
            gid: out.gid,
            size: out.size,
            mtime_ms: out.mtime_ms,
            ctime_ms: out.ctime_ms,
            birthtime_ms: out.birthtime_ms,
        })
    }

    fn realpath(&self, path: &str) -> Result<String, Errno> {
        // SAFETY: two slices' pointers and lengths.
        text(4096, |out| unsafe { ffi::plat_realpath(path.as_ptr(), path.len(), out.as_mut_ptr(), out.len()) })
    }

    fn readdir(&self, path: &str) -> Result<Vec<String>, Errno> {
        let mut cap = 65536;
        loop {
            // SAFETY: two slices' pointers and lengths.
            let names =
                text(cap, |out| unsafe { ffi::plat_readdir(path.as_ptr(), path.len(), out.as_mut_ptr(), out.len()) });
            match names {
                Err(Errno::ERANGE) if cap < READDIR_MAX => cap *= 4,
                // A NUL follows each name.
                names => return Ok(names?.split_terminator('\0').map(str::to_owned).collect()),
            }
        }
    }

    fn mkdir_all(&self, path: &str, mode: u32) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_mkdir_all(path.as_ptr(), path.len(), mode) })
    }

    fn unlink(&self, path: &str) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_unlink(path.as_ptr(), path.len()) })
    }

    fn rmdir(&self, path: &str) -> Result<(), Errno> {
        // SAFETY: a slice's pointer and length.
        done(unsafe { ffi::plat_rmdir(path.as_ptr(), path.len()) })
    }

    fn executable(&self, path: &str) -> bool {
        const X_OK: i32 = 1;
        // SAFETY: a slice's pointer and length.
        unsafe { ffi::plat_access(path.as_ptr(), path.len(), X_OK) == 0 }
    }

    fn mkdtemp(&self, prefix: &str) -> Result<String, Errno> {
        // SAFETY: two slices' pointers and lengths.
        text(1024, |out| unsafe { ffi::plat_mkdtemp(prefix.as_ptr(), prefix.len(), out.as_mut_ptr(), out.len()) })
    }

    fn write_path(&self, path: &str, data: &[u8]) -> Result<(), Errno> {
        // SAFETY: two slices' pointers and lengths.
        done(unsafe { ffi::plat_write_path(path.as_ptr(), path.len(), data.as_ptr(), data.len()) })
    }

    fn log_open(&self, path: &str) -> Option<Fd> {
        // SAFETY: a slice's pointer and length.
        fd(unsafe { ffi::plat_log_open(path.as_ptr(), path.len()) }).ok()
    }

    fn unix_listen(&self, path: &str) -> Result<Fd, Errno> {
        // SAFETY: a slice's pointer and length.
        fd(unsafe { ffi::plat_unix_listen(path.as_ptr(), path.len()) })
    }

    fn unix_accept(&self, listener: Fd) -> Result<Fd, Errno> {
        // SAFETY: takes a descriptor.
        fd(unsafe { ffi::plat_unix_accept(listener.0) })
    }

    fn unix_connect(&self, path: &str) -> Result<Fd, Errno> {
        // SAFETY: a slice's pointer and length.
        fd(unsafe { ffi::plat_unix_connect(path.as_ptr(), path.len()) })
    }

    fn pid(&self) -> i32 {
        // SAFETY: takes nothing.
        unsafe { ffi::plat_pid() }
    }

    fn ppid(&self) -> i32 {
        // SAFETY: takes nothing.
        unsafe { ffi::plat_ppid() }
    }

    fn alive(&self, pid: i32) -> bool {
        // SAFETY: takes a number and sends no signal.
        unsafe { ffi::plat_alive(pid) == 1 }
    }

    fn hostname(&self) -> Result<String, Errno> {
        // SAFETY: a slice's pointer and length.
        text(256, |out| unsafe { ffi::plat_hostname(out.as_mut_ptr(), out.len()) })
    }

    fn sleep_ms(&self, ms: u32) {
        // SAFETY: takes a number.
        unsafe { ffi::plat_sleep_ms(ms) }
    }

    fn cpu_ms(&self) -> f64 {
        // SAFETY: takes nothing.
        unsafe { ffi::plat_cpu_ms() }
    }

    fn row_hashes(&self, rgba: &[u8], w: u32, out: &mut [u64]) {
        // SAFETY: two slices' pointers and lengths; rows past the end of `rgba` hash as 0.
        unsafe { ffi::plat_row_hashes(rgba.as_ptr(), rgba.len(), w, 0, out.as_mut_ptr(), out.len()) }
    }

    fn row_hashes_split(&self, rgba: &[u8], w: u32, x0: u32, x1: u32, out: &mut [u64], masked: &mut [u64]) {
        let (all, rest) = (out.as_mut_ptr(), masked.as_mut_ptr());
        // SAFETY: three slices' pointers and lengths; the shim clips the columns to `w` and fills as many rows as
        // both outputs have.
        unsafe {
            ffi::plat_row_hashes_split(rgba.as_ptr(), rgba.len(), w, 0, x0, x1, all, out.len(), rest, masked.len());
        }
    }
}
