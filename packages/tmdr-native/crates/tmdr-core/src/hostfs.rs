//! Files for the engine: stat, exists, realpath, readdir, mkdir, unlink, shaped like Node's so the kept TypeScript
//! reads them unchanged; and the directory and file watches behind `fs.watchDir` and `fs.watchFile`.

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
    armed: Armed,
}

/// The vnode watches that are set, by token. Every try takes a new token.
#[derive(Debug)]
struct Armed {
    by_token: BTreeMap<Token, WatchId>,
    next_token: u32,
}

pub const WATCH_TOKEN_BASE: u32 = 1_000_000;

impl Default for Watches {
    fn default() -> Watches {
        Watches { items: BTreeMap::new(), armed: Armed { by_token: BTreeMap::new(), next_token: WATCH_TOKEN_BASE } }
    }
}

impl Armed {
    /// None when `path` cannot be watched, as when it does not exist.
    fn arm(&mut self, plat: &dyn Plat, id: WatchId, path: &str) -> Option<Token> {
        let token = Token(self.next_token);
        self.next_token += 1;
        plat.watch_path(path, token).ok()?;
        self.by_token.insert(token, id);
        Some(token)
    }

    fn disarm(&mut self, plat: &dyn Plat, token: Option<Token>) {
        if let Some(token) = token {
            plat.unwatch_path(token);
            self.by_token.remove(&token);
        }
    }
}

/// "" while the file does not exist.
fn key_of(plat: &dyn Plat, path: &str) -> String {
    plat.stat(path, true).map(|st| st.key()).unwrap_or_default()
}

impl Watches {
    pub fn add(&mut self, plat: &dyn Plat, id: WatchId, kind: WatchKind, path: &str, interval_ms: f64, now: f64) {
        self.remove(plat, id);
        let token = self.armed.arm(plat, id, path);
        let key = if kind == WatchKind::File { key_of(plat, path) } else { String::new() };
        let next_poll = now + interval_ms;
        self.items.insert(id, Watch { kind, path: path.to_owned(), token, interval_ms, next_poll, key });
    }

    pub fn remove(&mut self, plat: &dyn Plat, id: WatchId) {
        if let Some(old) = self.items.remove(&id) {
            self.armed.disarm(plat, old.token);
        }
    }

    pub fn clear(&mut self, plat: &dyn Plat) {
        while let Some((_, old)) = self.items.pop_first() {
            self.armed.disarm(plat, old.token);
        }
    }

    /// A vnode event: the id it belongs to. A file watch follows its path to a new inode.
    pub fn vnode(&mut self, plat: &dyn Plat, token: Token) -> Option<WatchId> {
        let id = *self.armed.by_token.get(&token)?;
        let watch = self.items.get_mut(&id)?;
        if watch.kind == WatchKind::File {
            self.armed.disarm(plat, Some(token));
            watch.token = self.armed.arm(plat, id, &watch.path);
            watch.key = key_of(plat, &watch.path);
        }
        Some(id)
    }

    /// The file watches whose poll was due and whose stat changed.
    pub fn poll(&mut self, plat: &dyn Plat, now: f64) -> Vec<WatchId> {
        let mut changed = Vec::new();
        for (id, watch) in &mut self.items {
            if watch.kind != WatchKind::File || watch.next_poll > now {
                continue;
            }
            let key = key_of(plat, &watch.path);
            if key != watch.key {
                changed.push(*id);
                self.armed.disarm(plat, watch.token);
                watch.token = self.armed.arm(plat, *id, &watch.path);
                watch.key = key;
            }
            watch.next_poll = now + watch.interval_ms;
        }
        changed
    }

    /// Milliseconds until the next poll, at most `cap`.
    pub fn deadline(&self, now: f64, cap: f64) -> f64 {
        let files = self.items.values().filter(|watch| watch.kind == WatchKind::File);
        files.map(|watch| watch.next_poll - now).fold(cap, f64::min).max(0.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys::fake::Fake;

    const FILE: WatchId = WatchId(1);
    const DIR: WatchId = WatchId(2);

    /// Puts a file of `size` bytes at `path`.
    fn put(fake: &Fake, path: &str, size: u64) {
        fake.files.borrow_mut().insert(path.to_owned(), FileStat { size, ..FileStat::default() });
    }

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

    #[test]
    fn a_file_watch_follows_its_path_and_a_directory_watch_stays() {
        let (fake, mut watches) = (Fake::default(), Watches::default());
        put(&fake, "/d", 0);
        put(&fake, "/d/f", 1);
        watches.add(&fake, FILE, WatchKind::File, "/d/f", 100.0, 0.0);
        watches.add(&fake, DIR, WatchKind::Dir, "/d", 0.0, 0.0);
        assert_eq!(fake.calls(), ["watch_path /d/f 1000000", "stat /d/f", "watch_path /d 1000001"]);

        assert_eq!(watches.vnode(&fake, Token(1_000_001)), Some(DIR));
        assert_eq!(fake.calls(), [""; 0]);
        assert_eq!(watches.vnode(&fake, Token(1_000_000)), Some(FILE));
        assert_eq!(fake.calls(), ["unwatch_path 1000000", "watch_path /d/f 1000002", "stat /d/f"]);
        // The old inode's token means nothing any more.
        assert_eq!(watches.vnode(&fake, Token(1_000_000)), None);
        assert_eq!(watches.vnode(&fake, Token(1_000_002)), Some(FILE));
    }

    #[test]
    fn a_poll_reports_the_files_that_changed_once() {
        let (fake, mut watches) = (Fake::default(), Watches::default());
        put(&fake, "/d", 0);
        watches.add(&fake, FILE, WatchKind::File, "/f", 100.0, 0.0);
        watches.add(&fake, DIR, WatchKind::Dir, "/d", 0.0, 0.0);
        fake.calls();

        // Not due yet, then due and still missing.
        put(&fake, "/d", 7);
        assert_eq!(watches.poll(&fake, 99.0), []);
        assert_eq!(fake.calls(), [""; 0]);
        assert_eq!(watches.poll(&fake, 100.0), []);
        assert_eq!(fake.calls(), ["stat /f"]);

        put(&fake, "/f", 1);
        assert_eq!(watches.poll(&fake, 200.0), [FILE]);
        assert_eq!(fake.calls(), ["stat /f", "watch_path /f 1000002"]);
        put(&fake, "/f", 2);
        assert_eq!(watches.poll(&fake, 300.0), [FILE]);
        assert_eq!(fake.calls(), ["stat /f", "unwatch_path 1000002", "watch_path /f 1000003"]);
        assert_eq!(watches.poll(&fake, 400.0), []);

        // What a vnode event told is not told again.
        put(&fake, "/f", 3);
        assert_eq!(watches.vnode(&fake, Token(1_000_003)), Some(FILE));
        assert_eq!(watches.poll(&fake, 500.0), []);
    }

    #[test]
    fn an_id_used_again_replaces_its_watch() {
        let (fake, mut watches) = (Fake::default(), Watches::default());
        put(&fake, "/a", 0);
        put(&fake, "/b", 0);
        watches.add(&fake, DIR, WatchKind::Dir, "/a", 0.0, 0.0);
        watches.add(&fake, DIR, WatchKind::Dir, "/b", 0.0, 0.0);
        assert_eq!(fake.calls(), ["watch_path /a 1000000", "unwatch_path 1000000", "watch_path /b 1000001"]);
        watches.remove(&fake, FILE);
        watches.clear(&fake);
        assert_eq!(fake.calls(), ["unwatch_path 1000001"]);
        assert_eq!(watches.vnode(&fake, Token(1_000_001)), None);
    }

    #[test]
    fn the_deadline_is_the_next_poll_of_a_file() {
        let (fake, mut watches) = (Fake::default(), Watches::default());
        watches.add(&fake, DIR, WatchKind::Dir, "/d", 0.0, 0.0);
        assert_eq!(watches.deadline(0.0, 1000.0), 1000.0);
        watches.add(&fake, FILE, WatchKind::File, "/f", 100.0, 0.0);
        watches.add(&fake, WatchId(3), WatchKind::File, "/g", 5000.0, 0.0);
        assert_eq!(watches.deadline(30.0, 1000.0), 70.0);
        assert_eq!(watches.deadline(130.0, 1000.0), 0.0);
    }
}
