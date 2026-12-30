//! The runtime's state: the views, what the engine waits for, the watches and the socket, and the events for the
//! engine. Each piece of state has one owner; this struct only routes between them.

#![expect(unused_variables, reason = "not ported yet")]

use std::collections::BTreeMap;
use std::fmt;

use crate::engine::bridge::Reply;
use crate::engine::tells::{Colors, Tell};
use crate::hostfs::{WatchId, Watches};
use crate::screen::Screen;
use crate::syncsock::SyncSocket;
use crate::sys::{Asset, CallId, Fd, RequestId, Sys, Token, ViewId, ViewSize, WebEvent};
use crate::term::keys::KeyTable;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Preview,
    Dump,
    Selftest,
}

/// The engine's name for one of its workers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct WorkerId(pub u32);

impl fmt::Display for WorkerId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

/// What an evaluation's answer is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Awaiting {
    /// The engine's page.eval or worker.eval call.
    Engine(CallId),
    /// The worker's embedded script finished; then worker.open is answered.
    WorkerInstalled { id: WorkerId, call: CallId },
    /// pageNative.wheel: the dirt it answers paces the next frame.
    Wheel,
    /// pageNative.pointer: the CSS cursor under the pointer.
    Cursor,
    /// pageNative.selection: the text to copy.
    Selection,
    /// engine.js, evaluated in the engine view once its document loaded.
    EngineScript,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkerKind {
    Lexer,
    Mermaid,
}

impl WorkerKind {
    pub fn parse(name: &str) -> Option<WorkerKind> {
        match name {
            "lexer" => Some(WorkerKind::Lexer),
            "mermaid" => Some(WorkerKind::Mermaid),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            WorkerKind::Lexer => "lexer",
            WorkerKind::Mermaid => "mermaid",
        }
    }

    /// The script the worker runs.
    pub fn script(self) -> Asset {
        match self {
            WorkerKind::Lexer => Asset::LexerJs,
            WorkerKind::Mermaid => Asset::MermaidJs,
        }
    }
}

/// How far a worker is. The worker.open call is answered once its script ran, or when the worker ends before that.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkerState {
    Loading { call: CallId },
    Installing { call: CallId },
    Ready,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Worker {
    pub view: ViewId,
    pub kind: WorkerKind,
    pub state: WorkerState,
}

pub const TTY_TOKEN: Token = Token(1);

pub struct App<'a> {
    pub sys: Sys<'a>,
    pub mode: Mode,
    pub file: String,
    pub engine: Option<ViewId>,
    pub page: Option<ViewId>,
    pub page_size: ViewSize,
    pub workers: BTreeMap<WorkerId, Worker>,
    /// The engine's ready call, until it can be answered.
    pub ready_call: Option<CallId>,
    /// The engine made its listening call: every listener exists, so events can go to it. Until then they wait in
    /// `tells`.
    pub engine_ready: bool,
    pub colors_known: bool,
    pub colors: Colors,
    pub tells: Vec<Tell>,
    pub awaiting: BTreeMap<RequestId, Awaiting>,
    pub next_request: u64,
    pub watches: Watches,
    pub sync: SyncSocket,
    pub keys: KeyTable,
    pub exit: Option<u8>,
    pub dark: bool,
    pub title: String,
    pub dumped: String,
    pub logs: Vec<String>,
    pub screen: Screen,
    /// The self-test's own editor connection to the sync socket.
    pub test_client: Option<Fd>,
    /// TMDR_DEBUG=1: every web event on stderr.
    pub debug: bool,
}

/// The page's URL for a file, encoded as Node's pathToFileURL encodes a path.
pub fn md_url(path: &str) -> String {
    todo!("app.blood md_url")
}

/// Decodes %XX escapes; bytes that do not form UTF-8 become U+FFFD.
pub fn percent_decode(s: &str) -> String {
    todo!("app.blood percent_decode")
}

impl<'a> App<'a> {
    pub fn new(sys: Sys<'a>, mode: Mode, file: &str) -> App<'a> {
        todo!("app.blood App.new")
    }

    /// A request id nothing else has.
    pub fn new_request(&mut self) -> RequestId {
        let request = RequestId(self.next_request);
        self.next_request += 1;
        request
    }

    pub fn await_reply(&mut self, what: Awaiting) -> RequestId {
        let request = self.new_request();
        self.awaiting.insert(request, what);
        request
    }

    /// Opens the engine view (and, to preview, the page view at once, so both WebContent processes start together).
    pub fn open_views(&mut self) {
        todo!("app.blood App.open_views")
    }

    pub fn open_engine(&mut self) {
        todo!("app.blood App.open_engine")
    }

    /// The engine's log call: the line and a newline on stderr, as it is.
    pub fn log(&mut self, line: &str) {
        todo!("app.blood App.log")
    }

    /// Answers ready once the terminal's colours are known.
    pub fn answer_ready(&mut self) {
        todo!("app.blood App.answer_ready")
    }

    pub fn history_json(&self) -> String {
        todo!("app.blood App.history_json")
    }

    pub fn open_worker(&mut self, id: WorkerId, kind: &str, call: CallId) -> Reply {
        todo!("app.blood App.open_worker")
    }

    pub fn close_worker(&mut self, id: WorkerId) {
        todo!("app.blood App.close_worker")
    }

    /// Routes one event from the web backend.
    pub fn handle(&mut self, event: WebEvent) {
        todo!("app.blood App.handle")
    }

    pub fn tell_changed(&mut self, id: WatchId) {
        todo!("app.blood App.tell_changed")
    }

    /// A new engine after its process ended: it holds nothing the files and the page's history cannot rebuild.
    pub fn restart_engine(&mut self) {
        todo!("app.blood App.restart_engine")
    }

    pub fn signalled(&mut self, signo: i32) {
        todo!("app.blood App.signalled")
    }

    /// Every event of this turn in one dispatch, once the engine is listening.
    pub fn flush_engine(&mut self) {
        todo!("app.blood App.flush_engine")
    }

    /// Drains the web backend's queue.
    pub fn drain_web(&mut self) {
        todo!("app.blood App.drain_web")
    }
}
