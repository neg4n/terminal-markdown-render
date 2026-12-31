//! A system of plain data for the tests of single modules: it answers what the test put in and writes down each call.
//! A call no test makes yet panics.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, VecDeque};
use std::io::{self, ErrorKind};

use super::*;

#[derive(Default)]
pub struct Fake {
    calls: RefCell<Vec<String>>,
    pub env: BTreeMap<&'static str, &'static str>,
    /// The files there are, by path.
    pub files: RefCell<BTreeMap<String, FileStat>>,
    /// What reads bring, in order, whatever the descriptor; then EAGAIN.
    pub reads: RefCell<VecDeque<Result<Vec<u8>, Errno>>>,
    /// The connections that wait to be accepted.
    pub accepts: RefCell<VecDeque<Fd>>,
    /// What single writes answer, in order; then they take everything.
    pub writes: RefCell<VecDeque<Result<usize, Errno>>>,
    /// How many `write_all`s fail before one succeeds.
    pub stuck_writes: Cell<u32>,
    /// How the programs that are run end, in order. A run after the last of them panics.
    pub runs: RefCell<VecDeque<Result<Output, ErrorKind>>>,
    /// The files that may be executed.
    pub executables: Vec<&'static str>,
    /// What the terminal on stdin and stdout replies to a question. None when they are no terminal.
    pub terminal_reply: Option<&'static str>,
    /// How many views were opened. Their ids count from 1.
    views: Cell<u32>,
    /// No folder can be made and no path written to.
    pub read_only: bool,
}

impl Fake {
    pub const TTY: Fd = Fd(3);
    pub const LISTENER: Fd = Fd(4);
    pub const CONNECTED: Fd = Fd(5);

    pub fn sys(&self) -> Sys<'_> {
        Sys { web: self, plat: self, assets: self, env: self, process: self, stdio: self }
    }

    /// The calls since the last time this was asked.
    pub fn calls(&self) -> Vec<String> {
        self.calls.take()
    }

    fn called(&self, call: String) {
        self.calls.borrow_mut().push(call);
    }
}

/// Methods no test needs yet.
macro_rules! unused {
    ($(fn $name:ident(&self $(, _: $arg:ty)*) $(-> $ret:ty)?;)*) => {$(
        fn $name(&self $(, _: $arg)*) $(-> $ret)? {
            unimplemented!("{}", stringify!($name))
        }
    )*};
}

impl Plat for Fake {
    fn shm_put(&self, name: &str, data: &[u8]) -> Result<(), Errno> {
        self.called(format!("shm_put {name} {data:?}"));
        Ok(())
    }

    fn shm_unlink(&self, name: &str) -> Result<(), Errno> {
        self.called(format!("shm_unlink {name}"));
        Ok(())
    }

    fn temp_put(&self, data: &[u8]) -> Result<String, Errno> {
        self.called(format!("temp_put {data:?}"));
        Ok("/tmp/probe".to_owned())
    }

    /// Fails for a path that is not in `files`.
    fn watch_path(&self, path: &str, token: Token) -> Result<(), Errno> {
        self.called(format!("watch_path {path} {token}"));
        if self.files.borrow().contains_key(path) { Ok(()) } else { Err(Errno(2)) }
    }

    fn unwatch_path(&self, token: Token) {
        self.called(format!("unwatch_path {token}"));
    }

    fn tty_open(&self) -> Result<Fd, Errno> {
        self.called("tty_open".to_owned());
        Ok(Fake::TTY)
    }

    fn tty_raw(&self, fd: Fd) -> Result<(), Errno> {
        self.called(format!("tty_raw {}", fd.0));
        Ok(())
    }

    fn tty_restore(&self, fd: Fd) {
        self.called(format!("tty_restore {}", fd.0));
    }

    fn tty_size(&self, fd: Fd) -> Result<Winsize, Errno> {
        self.called(format!("tty_size {}", fd.0));
        Ok(Winsize { cols: 100, rows: 40, px_w: 1800, px_h: 1600 })
    }

    fn crash_reset(&self, fd: Fd, reset: &str) {
        self.called(format!("crash_reset {} {reset}", fd.0));
    }

    fn crash_owned(&self, slot: OwnedSlot, shm: bool, name: &str) {
        self.called(format!("crash_owned {slot:?} {shm} {name}"));
    }

    fn tty_drop_output(&self, fd: Fd) {
        self.called(format!("tty_drop_output {}", fd.0));
    }

    fn read(&self, _: Fd, buf: &mut [u8]) -> Result<usize, Errno> {
        let bytes = self.reads.borrow_mut().pop_front().unwrap_or(Err(Errno::EAGAIN))?;
        buf[..bytes.len()].copy_from_slice(&bytes);
        Ok(bytes.len())
    }

    fn write(&self, fd: Fd, bytes: &[u8]) -> Result<usize, Errno> {
        self.called(format!("write {} {}", fd.0, String::from_utf8_lossy(bytes)));
        self.writes.borrow_mut().pop_front().unwrap_or(Ok(bytes.len()))
    }

    fn write_all(&self, fd: Fd, bytes: &[u8]) -> Result<(), Errno> {
        self.called(format!("write_all {} {}", fd.0, String::from_utf8_lossy(bytes)));
        if self.stuck_writes.get() == 0 {
            return Ok(());
        }
        self.stuck_writes.update(|n| n - 1);
        Err(Errno::EAGAIN)
    }

    fn close(&self, fd: Fd) {
        self.called(format!("close {}", fd.0));
    }

    fn stat(&self, path: &str, _: bool) -> Result<FileStat, Errno> {
        self.called(format!("stat {path}"));
        self.files.borrow().get(path).copied().ok_or(Errno(2))
    }

    fn unlink(&self, path: &str) -> Result<(), Errno> {
        self.called(format!("unlink {path}"));
        Ok(())
    }

    fn unix_listen(&self, path: &str) -> Result<Fd, Errno> {
        self.called(format!("unix_listen {path}"));
        Ok(Fake::LISTENER)
    }

    fn unix_connect(&self, path: &str) -> Result<Fd, Errno> {
        self.called(format!("unix_connect {path}"));
        Ok(Fake::CONNECTED)
    }

    fn unix_accept(&self, _: Fd) -> Result<Fd, Errno> {
        self.accepts.borrow_mut().pop_front().ok_or(Errno::EAGAIN)
    }

    fn pid(&self) -> i32 {
        42
    }

    fn isatty(&self, _: Fd) -> bool {
        self.terminal_reply.is_some()
    }

    fn tty_ask(&self, input: Fd, output: Fd, query: &str, end: u8, timeout_ms: u32) -> Result<Vec<u8>, Errno> {
        self.called(format!("tty_ask {} {} {query} {} {timeout_ms}", input.0, output.0, char::from(end)));
        Ok(self.terminal_reply.unwrap_or_default().into())
    }

    fn realpath(&self, path: &str) -> Result<String, Errno> {
        Ok(format!("/real/{path}"))
    }

    fn executable(&self, path: &str) -> bool {
        self.executables.contains(&path)
    }

    fn mkdtemp(&self, prefix: &str) -> Result<String, Errno> {
        self.called(format!("mkdtemp {prefix}"));
        if self.read_only { Err(Errno(13)) } else { Ok(format!("{prefix}abc123")) }
    }

    fn rmdir(&self, path: &str) -> Result<(), Errno> {
        self.called(format!("rmdir {path}"));
        Ok(())
    }

    fn write_path(&self, path: &str, data: &[u8]) -> Result<(), Errno> {
        self.called(format!("write_path {path} {}", String::from_utf8_lossy(data)));
        if self.read_only { Err(Errno(13)) } else { Ok(()) }
    }

    fn hostname(&self) -> Result<String, Errno> {
        Ok("host.local".to_owned())
    }

    fn sleep_ms(&self, ms: u32) {
        self.called(format!("sleep_ms {ms}"));
    }

    unused! {
        fn clipboard_write(&self, _: &str) -> Result<(), Errno>;
        fn open_url(&self, _: &str) -> Result<(), Errno>;
        fn reveal(&self, _: &str) -> Result<(), Errno>;
        fn display_scale(&self, _: Winsize) -> f64;
        fn watch_signal(&self, _: i32) -> Result<(), Errno>;
        fn write_ended_by(&self) -> Option<i32>;
        fn readdir(&self, _: &str) -> Result<Vec<String>, Errno>;
        fn mkdir_all(&self, _: &str, _: u32) -> Result<(), Errno>;
        fn log_open(&self, _: &str) -> Option<Fd>;
        fn ppid(&self) -> i32;
        fn alive(&self, _: i32) -> bool;
        fn cpu_ms(&self) -> f64;
        fn row_hashes(&self, _: &[u8], _: u32, _: &mut [u64]);
        fn row_hashes_split(&self, _: &[u8], _: u32, _: u32, _: u32, _: &mut [u64], _: &mut [u64]);
    }
}

impl Web for Fake {
    fn watch_fd(&self, fd: Fd, token: Token) {
        self.called(format!("watch_fd {} {token}", fd.0));
    }

    fn unwatch_fd(&self, fd: Fd) {
        self.called(format!("unwatch_fd {}", fd.0));
    }

    fn open(&self, role: Role, _: ViewSize, _: &str, _: &str) -> ViewId {
        self.views.update(|n| n + 1);
        self.called(format!("open {role:?} {}", self.views.get()));
        ViewId(self.views.get())
    }

    fn close(&self, view: ViewId) {
        self.called(format!("close view {}", view.0));
    }

    fn load_url(&self, view: ViewId, url: &str) {
        self.called(format!("load_url {} {url}", view.0));
    }

    fn load_html(&self, view: ViewId, _: &str, base: &str) {
        self.called(format!("load_html {} {base}", view.0));
    }

    fn reload(&self, view: ViewId) {
        self.called(format!("reload {}", view.0));
    }

    fn eval(&self, view: ViewId, _: World, _: Eval, _: &str, request: RequestId) {
        self.called(format!("eval {} for {}", view.0, request.0));
    }

    fn reply(&self, call: CallId, answer: Result<&str, &str>) {
        self.called(format!("reply {} {answer:?}", call.0));
    }

    unused! {
        fn start(&self) -> Result<(), WebStartFailed>;
        fn wait(&self, _: u32);
        fn next_event(&self) -> Option<WebEvent>;
        fn now_ms(&self) -> f64;
        fn resize(&self, _: ViewId, _: ViewSize);
        fn set_dark(&self, _: ViewId, _: bool);
        fn set_scale(&self, _: f64);
        fn go_to(&self, _: ViewId, _: u32) -> bool;
        fn history(&self, _: ViewId) -> Option<String>;
        fn post(&self, _: ViewId, _: &str);
        fn respond(&self, _: TaskId, _: u32, _: &str, _: &str);
        fn respond_file(&self, _: TaskId, _: &str);
        fn decide(&self, _: NavId, _: bool);
        fn pointer(&self, _: ViewId, _: PointerInput);
        fn key(&self, _: ViewId, _: KeyInput<'_>);
        fn insert_text(&self, _: ViewId, _: &str);
        fn snapshot(&self, _: ViewId, _: Rect, _: u32, _: &mut [u8]) -> Result<FrameInfo, SnapshotFailed>;
        fn peek(&self, _: ViewId, _: Peek<'_>);
        fn peek_take(&self, _: RequestId, _: PeekShot<'_>) -> Result<FrameInfo, PeekFailed>;
        fn peek_stop(&self);
    }
}

impl Env for Fake {
    fn var(&self, name: &str) -> Option<String> {
        self.env.get(name).map(|value| (*value).to_owned())
    }

    unused! {
        fn vars(&self) -> Vec<(String, String)>;
    }
}

impl Assets for Fake {
    fn text(&self, asset: Asset) -> &'static str {
        match asset {
            Asset::GhosttyScript => "the ghostty script",
            Asset::ItermList => "the iterm list",
            Asset::ItermSplit => "the iterm split",
            Asset::PageJs => "the page script",
            Asset::MermaidJs => "the mermaid script",
            other => unimplemented!("{other:?}"),
        }
    }
}

impl Process for Fake {
    fn run(&self, bin: &str, args: &[&str], input: Option<&str>, timeout_ms: u32) -> io::Result<Output> {
        let call = format!("run {bin} {args:?} {input:?} {timeout_ms}");
        self.called(call.clone());
        let run = self.runs.borrow_mut().pop_front();
        run.unwrap_or_else(|| panic!("no answer left for {call}")).map_err(io::Error::from)
    }

    unused! {
        fn self_path(&self) -> io::Result<String>;
    }
}

impl Stdio for Fake {
    fn print_err(&self, line: &str) {
        self.called(format!("print_err {line}"));
    }

    unused! {
        fn print_out(&self, _: &str);
    }
}
