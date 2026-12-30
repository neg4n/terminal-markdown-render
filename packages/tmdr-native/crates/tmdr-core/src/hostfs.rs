//! Files for the engine: stat, exists, realpath, readdir, mkdir, unlink, shaped like Node's so the kept TypeScript
//! reads them unchanged; and the directory and file watches behind `fs.watchDir` and `fs.watchFile`.

#![expect(dead_code, unused_variables, reason = "not ported yet")]

use std::collections::BTreeMap;

use crate::engine::json::{jbool, jnum};
use crate::sys::{Errno, FileStat, Plat, Token};
use crate::text::float;

/// A failed file operation: Node's error message, `ENOENT: no such file or directory, stat '/x'`.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{}: {errno}, {syscall} '{path}'", .errno.code())]
pub struct FsFailure {
    pub errno: Errno,
    pub syscall: &'static str,
    pub path: String,
}

fn failed(syscall: &'static str, path: &str) -> impl FnOnce(Errno) -> FsFailure {
    move |errno| FsFailure { errno, syscall, path: path.to_owned() }
}

pub fn fs_stat(plat: &dyn Plat, path: &str, follow: bool) -> Result<FileStat, FsFailure> {
    plat.stat(path, follow).map_err(failed(if follow { "stat" } else { "lstat" }, path))
}

const S_IFMT: u32 = 0xF000;
const S_IFREG: u32 = 0x8000;
const S_IFDIR: u32 = 0x4000;
const S_IFLNK: u32 = 0xA000;

impl FileStat {
    pub fn is_file(&self) -> bool {
        self.mode & S_IFMT == S_IFREG
    }

    pub fn is_dir(&self) -> bool {
        self.mode & S_IFMT == S_IFDIR
    }

    pub fn is_symlink(&self) -> bool {
        self.mode & S_IFMT == S_IFLNK
    }

    /// A StatResult of protocol.ts.
    pub fn json(&self) -> String {
        format!(
            "{{\"dev\":{},\"ino\":{},\"mode\":{},\"nlink\":{},\"uid\":{},\"gid\":{},\"size\":{},\"mtimeMs\":{},\"ctimeMs\":{},\"birthtimeMs\":{},\"isFile\":{},\"isDirectory\":{},\"isSymbolicLink\":{}}}",
            self.dev,
            self.ino,
            self.mode,
            self.nlink,
            self.uid,
            self.gid,
            self.size,
            jnum(self.mtime_ms),
            jnum(self.ctime_ms),
            jnum(self.birthtime_ms),
            jbool(self.is_file()),
            jbool(self.is_dir()),
            jbool(self.is_symlink()),
        )
    }

    /// What watched-file.ts compares: every field that changes when a file is replaced or written.
    pub fn key(&self) -> String {
        format!(
            "{}:{}:{}:{}:{}:{}:{}:{}:{}",
            self.dev,
            self.ino,
            self.mode,
            self.uid,
            self.gid,
            self.size,
            float(self.mtime_ms),
            float(self.ctime_ms),
            float(self.birthtime_ms),
        )
    }
}

pub fn fs_exists(plat: &dyn Plat, path: &str) -> bool {
    plat.stat(path, true).is_ok()
}

pub fn fs_realpath(plat: &dyn Plat, path: &str) -> Result<String, FsFailure> {
    plat.realpath(path).map_err(failed("realpath", path))
}

pub fn fs_readdir(plat: &dyn Plat, path: &str) -> Result<Vec<String>, FsFailure> {
    plat.readdir(path).map_err(failed("scandir", path))
}

pub fn fs_mkdir(plat: &dyn Plat, path: &str, mode: u32) -> Result<(), FsFailure> {
    plat.mkdir_all(path, mode).map_err(failed("mkdir", path))
}

pub fn fs_unlink(plat: &dyn Plat, path: &str) -> Result<(), FsFailure> {
    plat.unlink(path).map_err(failed("unlink", path))
}

// ------------------------------------------------------------------ watches

/// The engine's name for one of its watches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct WatchId(pub u32);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WatchKind {
    Dir,
    File,
}

#[derive(Clone, Debug)]
pub struct Watch {
    pub kind: WatchKind,
    pub path: String,
    /// The vnode watch's token; none while the path does not exist.
    pub token: Option<Token>,
    pub interval_ms: f64,
    pub next_poll: f64,
    pub key: String,
}

/// The engine's watches by id. A directory watch is a vnode source on the directory (it sees a rename-over save);
/// a file watch is a vnode source on the file's inode plus a stat poll, like Node's fs.watchFile.
#[derive(Debug)]
pub struct Watches {
    items: BTreeMap<WatchId, Watch>,
    by_token: BTreeMap<Token, WatchId>,
    next_token: u32,
}

pub const WATCH_TOKEN_BASE: u32 = 1_000_000;

impl Default for Watches {
    fn default() -> Watches {
        Watches { items: BTreeMap::new(), by_token: BTreeMap::new(), next_token: WATCH_TOKEN_BASE }
    }
}

impl Watches {
    pub fn add(&mut self, plat: &dyn Plat, id: WatchId, kind: WatchKind, path: &str, interval_ms: f64, now: f64) {
        todo!("hostfs.blood Watches.add")
    }

    pub fn remove(&mut self, plat: &dyn Plat, id: WatchId) {
        todo!("hostfs.blood Watches.remove")
    }

    pub fn clear(&mut self, plat: &dyn Plat) {
        todo!("hostfs.blood Watches.clear")
    }

    /// A vnode event: the id it belongs to. A file watch follows its path to a new inode.
    pub fn vnode(&mut self, plat: &dyn Plat, token: Token) -> Option<WatchId> {
        todo!("hostfs.blood Watches.vnode")
    }

    /// The file watches whose poll was due and whose stat changed.
    pub fn poll(&mut self, plat: &dyn Plat, now: f64) -> Vec<WatchId> {
        todo!("hostfs.blood Watches.poll")
    }

    /// Milliseconds until the next poll, at most `cap`.
    pub fn deadline(&self, now: f64, cap: f64) -> f64 {
        todo!("hostfs.blood Watches.deadline")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nodes_error_message() {
        let f = FsFailure { errno: Errno(2), syscall: "stat", path: "/x".to_owned() };
        assert_eq!(f.to_string(), "ENOENT: no such file or directory, stat '/x'");
    }

    #[test]
    fn a_stat_for_the_engine() {
        let st = FileStat { dev: 1, ino: 2, mode: 0x81A4, nlink: 1, size: 9, mtime_ms: 1.5, ..FileStat::default() };
        assert_eq!(
            st.json(),
            r#"{"dev":1,"ino":2,"mode":33188,"nlink":1,"uid":0,"gid":0,"size":9,"mtimeMs":1.5,"ctimeMs":0.0,"birthtimeMs":0.0,"isFile":true,"isDirectory":false,"isSymbolicLink":false}"#
        );
        assert_eq!(st.key(), "1:2:33188:0:0:9:1.5:0.0:0.0");
    }
}
