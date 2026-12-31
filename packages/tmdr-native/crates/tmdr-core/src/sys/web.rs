//! shim/web.h: the web views and the events they queue.

use std::fmt;

/// Ids that count from 1; the shim never gives out 0.
macro_rules! ids {
    ($($(#[$doc:meta])* $name:ident($int:ty);)*) => {$(
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub struct $name(pub $int);

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(f)
            }
        }
    )*};
}

ids! {
    /// A web view.
    ViewId(u32);
    /// A call of the engine that waits for `Web::reply`.
    CallId(u64);
    /// A scheme request that waits for `Web::respond`.
    TaskId(u64);
    /// A navigation that waits for `Web::decide`.
    NavId(u64);
    /// An evaluation or a peek, named by the runtime.
    RequestId(u64);
    /// What a watch's events carry.
    Token(u32);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Page,
    Engine,
    Worker,
}

/// A view's size in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ViewSize {
    pub css_w: u32,
    pub css_h: u32,
}

/// A part of a view in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl Rect {
    /// The whole view.
    pub const WHOLE: Rect = Rect { x: 0, y: 0, w: 0, h: 0 };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum World {
    /// The page's own.
    Page,
    /// The page script's (`tmdr`).
    Isolated,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Eval {
    /// Runs the script for its effect and answers null.
    Run,
    /// Evaluates it as an expression, awaits a promise, and answers its JSON.
    Answer,
    /// Evaluates it as an expression that is no promise, and answers its JSON. The answer is in the queue when a snapshot
    /// asked for after it is back.
    Now,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PointerKind {
    Move,
    Down,
    Up,
    Drag,
    Leave,
}

/// A pointer event at CSS pixels from the view's top left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PointerInput {
    pub kind: PointerKind,
    /// 0 left, 1 middle, 2 right.
    pub button: u32,
    pub clicks: u32,
    pub mods: u8,
    pub x: f64,
    pub y: f64,
}

/// A key event for a view; `text` is what it types.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyInput<'a> {
    pub up: bool,
    /// A Unicode code point or one of term::keys' KEY_* values.
    pub code: u32,
    pub mods: u8,
    pub repeat: bool,
    pub text: &'a str,
}

/// A snapshot as it was taken: device pixels, how long it took and the window's backing scale.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FrameInfo {
    pub width: u32,
    pub height: u32,
    pub ms: f64,
    pub backing: f64,
}

/// A snapshot that was not taken: -1 no view, -2 no answer in time, else what WebKit or the conversion lacked.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{code}")]
pub struct SnapshotFailed {
    pub code: i32,
}

/// Why the system's web engine cannot start (Linux).
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum WebStartFailed {
    #[error(
        "the native renderer cannot start its sandbox.\nInstall bubblewrap (bwrap) and allow unprivileged user namespaces."
    )]
    Sandbox,
    #[error("the native renderer cannot start: WPE WebKit refused its display.")]
    Display,
    #[error(
        "the native renderer cannot start: libGLESv2.so.2 is missing.\nInstall it, for example libgles2 on Debian."
    )]
    Gles,
}

/// A snapshot of `rect` taken while the page is elsewhere (web_peek): `before` runs, the snapshot, then `after`.
#[derive(Clone, Copy, Debug)]
pub struct Peek<'a> {
    pub rect: Rect,
    pub px_w: u32,
    /// Of the snapshot, `rows` device rows from row `skip` on count; the rest is margin.
    pub skip: u32,
    pub rows: u32,
    /// The columns [x0, x1) that `PeekShot::masked` leaves out.
    pub x0: u32,
    pub x1: u32,
    pub before: &'a str,
    pub after: &'a str,
    /// The shared memory object to make of the pixels; empty for none.
    pub shm: &'a str,
    pub request: RequestId,
}

/// Where `Web::peek_take` puts what a peek took. An empty `rgba` leaves the pixels.
pub struct PeekShot<'a> {
    pub hashes: &'a mut [u64],
    pub masked: &'a mut [u64],
    pub rgba: &'a mut [u8],
}

/// A peek whose result does not fit or is not there. `info` is what the shim said of it all the same.
#[derive(Clone, Copy, Debug, PartialEq, thiserror::Error)]
#[error("{code}")]
pub struct PeekFailed {
    pub code: i32,
    pub info: FrameInfo,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NavKind {
    Link,
    BackForward,
    Reload,
    Other,
}

impl NavKind {
    pub fn name(self) -> &'static str {
        match self {
            NavKind::Link => "link",
            NavKind::BackForward => "backForward",
            NavKind::Reload => "reload",
            NavKind::Other => "other",
        }
    }
}

/// What the web engine reports. tmdr-sys parses it once; nothing else sees the wire struct.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WebEvent {
    /// The engine asks for something and waits for `Web::reply(call, ..)`. `json` is `{"op":..,"args":[..]}`.
    Call {
        view: ViewId,
        call: CallId,
        sync: bool,
        json: String,
    },
    /// The page script said something: ready, dirt, restored.
    PageSaid {
        view: ViewId,
        json: String,
    },
    Evaluated {
        request: RequestId,
        ok: bool,
        json: String,
    },
    Request {
        view: ViewId,
        task: TaskId,
        url: String,
    },
    RequestStopped {
        task: TaskId,
    },
    NavAsked {
        view: ViewId,
        nav: NavId,
        url: String,
        kind: NavKind,
        new_window: bool,
    },
    NavStarted {
        view: ViewId,
    },
    NavCommitted {
        view: ViewId,
        url: String,
    },
    NavInPage {
        view: ViewId,
        url: String,
    },
    NavFinished {
        view: ViewId,
    },
    NavFailed {
        view: ViewId,
        url: String,
    },
    ProcessGone {
        view: ViewId,
    },
    FdReady {
        token: Token,
    },
    PathChanged {
        token: Token,
    },
    Signal {
        token: Token,
    },
    /// A snapshot `Web::peek` asked for; `shm`: its shared memory object is made. `json` holds what the scripts around
    /// it answered.
    Peeked {
        request: RequestId,
        ok: bool,
        shm: bool,
        json: String,
    },
}

/// The web engine and the program's one run loop. A call for a view that is gone does nothing.
pub trait Web {
    // ---- run loop
    fn start(&self) -> Result<(), WebStartFailed>;
    /// Sleeps until an event is queued or the time is up.
    fn wait(&self, timeout_ms: u32);
    /// The next queued event.
    fn next_event(&self) -> Option<WebEvent>;
    /// One `FdReady` per wait while `fd` has something to read. A descriptor already watched keeps its token.
    fn watch_fd(&self, fd: super::Fd, token: Token);
    fn unwatch_fd(&self, fd: super::Fd);
    /// A clock that only goes forward.
    fn now_ms(&self) -> f64;

    // ---- views
    /// Opens a view that serves the URL scheme `scheme` (empty: none) and runs `user_script` in its pages.
    fn open(&self, role: Role, size: ViewSize, scheme: &str, user_script: &str) -> ViewId;
    fn close(&self, view: ViewId);
    fn resize(&self, view: ViewId, size: ViewSize);
    fn set_dark(&self, view: ViewId, dark: bool);
    /// Device pixels per CSS pixel of every view opened from now on, where the system does not say (Linux).
    fn set_scale(&self, scale: f64);
    fn load_url(&self, view: ViewId, url: &str);
    fn load_html(&self, view: ViewId, html: &str, base: &str);
    fn reload(&self, view: ViewId);
    /// Goes to an entry of the view's history; false when there is none.
    fn go_to(&self, view: ViewId, index: u32) -> bool;
    /// `{"active":..,"urls":[..]}`.
    fn history(&self, view: ViewId) -> Option<String>;

    // ---- scripts and messages
    fn eval(&self, view: ViewId, world: World, how: Eval, script: &str, request: RequestId);
    fn post(&self, view: ViewId, events_json: &str);
    /// Answers a call: its result as JSON, or why it failed, as text.
    fn reply(&self, call: CallId, answer: Result<&str, &str>);

    // ---- scheme tasks and navigation
    fn respond(&self, task: TaskId, status: u32, headers_json: &str, body: &str);
    fn respond_file(&self, task: TaskId, path: &str);
    fn decide(&self, nav: NavId, allow: bool);

    // ---- input
    fn pointer(&self, view: ViewId, pointer: PointerInput);
    fn key(&self, view: ViewId, key: KeyInput<'_>);
    fn insert_text(&self, view: ViewId, text: &str);

    // ---- frames
    /// Takes a snapshot of `rect`, `px_w` device pixels wide (0: the view's own scale), into `rgba`.
    fn snapshot(&self, view: ViewId, rect: Rect, px_w: u32, rgba: &mut [u8]) -> Result<FrameInfo, SnapshotFailed>;
    /// Asks for a peek; `WebEvent::Peeked` says it came.
    fn peek(&self, view: ViewId, peek: Peek<'_>);
    /// What a peek took, once.
    fn peek_take(&self, request: RequestId, into: PeekShot<'_>) -> Result<FrameInfo, PeekFailed>;
    /// Waits for the peeks under way and makes any that follows do nothing.
    fn peek_stop(&self);
}
