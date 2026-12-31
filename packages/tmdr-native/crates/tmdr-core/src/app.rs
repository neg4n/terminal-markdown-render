//! The runtime's state: the views, what the engine waits for, the watches and the socket, and the events for the
//! engine. Each piece of state has one owner; this struct only routes between them.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;
use std::mem;

use crate::engine::bridge::{Reply, answer};
use crate::engine::json::{json_field_bool, json_field_str, jstr};
use crate::engine::selftest::{SELFTEST_HTML, SELFTEST_PAGE_JS};
use crate::engine::tells::{Colors, Tell, encode_tells};
use crate::hostfs::{WatchId, Watches, fs_stat};
use crate::screen::Screen;
use crate::syncsock::SyncSocket;
use crate::sys::plat::{SIGHUP, SIGINT, SIGTERM, SIGWINCH};
use crate::sys::{Asset, CallId, Eval, Fd, RequestId, Role, Sys, TaskId, Token, ViewId, ViewSize, WebEvent, World};
use crate::term::keys::KeyTable;
use crate::text;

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
    /// Events that a frame took from the web backend to look at (App::page_moved_on). They are handled first.
    pub looked_at: VecDeque<WebEvent>,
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

/// The size of the views nobody looks at, and of the page until the terminal says its own.
const HIDDEN_SIZE: ViewSize = ViewSize { css_w: 800, css_h: 600 };

/// The page's URL for a file, encoded as Node's pathToFileURL encodes a path.
pub fn md_url(path: &str) -> String {
    let mut out = String::from("md://local");
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~!$&'()*+,;=:@".contains(&byte) {
            out.push(byte.into());
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Decodes %XX escapes; bytes that do not form UTF-8 become U+FFFD.
pub fn percent_decode(s: &str) -> String {
    let digit = |byte: u8| char::from(byte).to_digit(16);
    let mut rest = s.as_bytes();
    let mut out = Vec::with_capacity(rest.len());
    while let [first, after @ ..] = rest {
        rest = after;
        if let (b'%', [high, low, after @ ..]) = (first, after)
            && let (Some(high), Some(low)) = (digit(*high), digit(*low))
        {
            out.push((high * 16 + low) as u8);
            rest = after;
        } else {
            out.push(*first);
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

impl<'a> App<'a> {
    pub fn new(sys: Sys<'a>, mode: Mode, file: &str) -> App<'a> {
        App {
            sys,
            mode,
            file: file.to_owned(),
            engine: None,
            page: None,
            page_size: HIDDEN_SIZE,
            workers: BTreeMap::new(),
            ready_call: None,
            engine_ready: false,
            colors_known: mode != Mode::Preview,
            colors: Colors::light(),
            tells: Vec::new(),
            awaiting: BTreeMap::new(),
            next_request: 1,
            looked_at: VecDeque::new(),
            watches: Watches::default(),
            sync: SyncSocket::default(),
            keys: KeyTable::initial(),
            exit: None,
            dark: false,
            title: String::new(),
            dumped: String::new(),
            logs: Vec::new(),
            screen: Screen::inactive(),
            test_client: None,
            debug: false,
        }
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
        self.open_engine();
        let web = self.sys.web;
        let script = match self.mode {
            Mode::Dump => return,
            Mode::Selftest => SELFTEST_PAGE_JS,
            Mode::Preview => self.sys.assets.text(Asset::PageJs),
        };
        let page = web.open(Role::Page, self.page_size, "md", script);
        self.page = Some(page);
        if self.mode == Mode::Preview {
            web.load_url(page, &md_url(&self.file));
        }
    }

    pub fn open_engine(&mut self) {
        let web = self.sys.web;
        let engine = web.open(Role::Engine, HIDDEN_SIZE, "tmdr", "");
        self.engine = Some(engine);
        web.load_url(engine, "tmdr://engine/index.html");
    }

    /// The engine's log call: the line and a newline on stderr, as it is.
    pub fn log(&mut self, line: &str) {
        if self.mode == Mode::Selftest {
            self.logs.push(line.to_owned());
        }
        self.sys.stdio.print_err(line);
    }

    /// Answers ready once the terminal's colours are known.
    pub fn answer_ready(&mut self) {
        if !self.colors_known {
            return;
        }
        let Some(call) = self.ready_call.take() else { return };
        let env = self.sys.env;
        let state = env.var_non_empty("XDG_STATE_HOME");
        let tmp = env.var_non_empty("TMPDIR").unwrap_or_else(|| "/tmp".to_owned());
        let boot = format!(
            "{{\"mode\":\"{}\",\"file\":{},\"pid\":{},\"stateHome\":{},\"home\":{},\"tmpdir\":{},\"colors\":{}}}",
            if self.mode == Mode::Dump { "dump" } else { "preview" },
            jstr(&self.file),
            self.sys.plat.pid(),
            state.map_or_else(|| "null".to_owned(), |state| jstr(&state)),
            jstr(&env.var("HOME").unwrap_or_else(|| "/".to_owned())),
            jstr(if tmp.len() > 1 { tmp.strip_suffix('/').unwrap_or(&tmp) } else { &tmp }),
            self.colors.json(),
        );
        self.sys.web.reply(call, Ok(&boot));
    }

    pub fn history_json(&self) -> String {
        let history = self.page.and_then(|page| self.sys.web.history(page));
        history.unwrap_or_else(|| "{\"active\":0,\"urls\":[]}".to_owned())
    }

    pub fn open_worker(&mut self, id: WorkerId, kind: &str, call: CallId) -> Reply {
        let Some(kind) = WorkerKind::parse(kind) else { return Reply::Err(format!("tmdr: no worker kind {kind}")) };
        self.close_worker(id);
        let web = self.sys.web;
        let view = web.open(Role::Worker, HIDDEN_SIZE, "", "");
        let name = kind.name();
        let html = format!(
            "<!doctype html><html><head><meta charset=\"utf-8\"><title>{name}</title></head><body></body></html>"
        );
        web.load_html(view, &html, &format!("https://{name}.tmdr.invalid/"));
        self.workers.insert(id, Worker { view, kind, state: WorkerState::Loading { call } });
        Reply::Later
    }

    pub fn close_worker(&mut self, id: WorkerId) {
        let Some(worker) = self.workers.remove(&id) else { return };
        self.sys.web.close(worker.view);
        if let WorkerState::Loading { call } | WorkerState::Installing { call } = worker.state {
            self.sys.web.reply(call, Err("tmdr: the worker closed"));
        }
    }

    fn worker_of_view(&self, view: ViewId) -> Option<WorkerId> {
        self.workers.iter().find(|(_, worker)| worker.view == view).map(|(id, _)| *id)
    }

    fn worker_loaded(&mut self, view: ViewId) {
        let Some(id) = self.worker_of_view(view) else { return };
        let Some(Worker { kind, state: WorkerState::Loading { call }, .. }) = self.workers.get(&id).copied() else {
            return;
        };
        let request = self.await_reply(Awaiting::WorkerInstalled { id, call });
        self.sys.web.eval(view, World::Page, Eval::Run, self.sys.assets.text(kind.script()), request);
        self.workers.insert(id, Worker { view, kind, state: WorkerState::Installing { call } });
    }

    fn worker_failed(&mut self, view: ViewId, why: &str) {
        let Some(id) = self.worker_of_view(view) else { return };
        let Some(worker) = self.workers.remove(&id) else { return };
        self.sys.web.close(worker.view);
        match worker.state {
            WorkerState::Ready => self.tells.push(Tell::WorkerGone { id }),
            WorkerState::Loading { call } | WorkerState::Installing { call } => self.sys.web.reply(call, Err(why)),
        }
    }

    fn evaluated(&mut self, request: RequestId, ok: bool, json: &str) {
        let Some(what) = self.awaiting.remove(&request) else { return };
        let web = self.sys.web;
        match what {
            Awaiting::Engine(call) => web.reply(call, if ok { Ok(json) } else { Err(json) }),
            Awaiting::WorkerInstalled { id, call } => {
                if !ok {
                    web.reply(call, Err(&format!("tmdr: the {id} worker's script failed: {json}")));
                    // Not close_worker, which answers the call too.
                    if let Some(worker) = self.workers.remove(&id) {
                        web.close(worker.view);
                    }
                } else if let Some(worker) = self.workers.get_mut(&id) {
                    worker.state = WorkerState::Ready;
                    web.reply(call, Ok("null"));
                }
            }
            Awaiting::Wheel => self.wheel_answer(ok, json),
            Awaiting::Cursor => self.cursor_answer(ok.then_some(json)),
            Awaiting::Selection if ok => self.selection_answer(json),
            Awaiting::EngineScript if !ok => self.log(&format!("tmdr: engine.js failed: {json}")),
            Awaiting::Selection | Awaiting::EngineScript => {}
        }
    }

    /// Serves the engine's own files: the page, the bundle, and file bytes for native.readFile.
    fn serve_engine(&self, task: TaskId, url: &str) {
        let Sys { web, plat, assets, .. } = self.sys;
        let path = url.strip_prefix("tmdr://engine").unwrap_or_default();
        if path == "/" || path == "/index.html" {
            let html = if self.mode == Mode::Selftest { SELFTEST_HTML } else { assets.text(Asset::EngineHtml) };
            web.respond(task, 200, r#"{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}"#, html);
        } else if path == "/engine.js" {
            let headers = r#"{"Content-Type":"text/javascript; charset=utf-8","Cache-Control":"no-store"}"#;
            web.respond(task, 200, headers, assets.text(Asset::EngineJs));
        } else if let Some(file) = path.strip_prefix("/fs?path=").map(percent_decode)
            && fs_stat(plat, &file, true).is_ok_and(|st| st.is_file())
        {
            web.respond_file(task, &file);
        } else {
            web.respond(task, 404, "{}", "");
        }
    }

    fn page_said(&mut self, json: &str) {
        match json_field_str(json, "t").as_str() {
            "ready" => self.tells.push(Tell::PageReady { url: json_field_str(json, "url") }),
            "dirt" => {
                self.perf(|| format!("dirt {json}"));
                self.page_dirt(json);
            }
            // The page says where focus is before the dirt of the same change, in order with the keys.
            "typing" => self.keys.set_typing(json_field_bool(json, "typing")),
            "restored" => {
                self.hold_frames();
                self.tells.push(Tell::PageRestored { url: json_field_str(json, "url") });
            }
            _ => {}
        }
    }

    /// Routes one event from the web backend.
    pub fn handle(&mut self, event: WebEvent) {
        let web = self.sys.web;
        let of_page = |view: ViewId| self.page == Some(view);
        let of_engine = |view: ViewId| self.engine == Some(view);
        match event {
            WebEvent::Call { view, call, json, .. } => {
                if of_engine(view) {
                    answer(self, call, &json);
                } else {
                    web.reply(call, Err("tmdr: calls come from the engine view only"));
                }
            }
            WebEvent::PageSaid { view, json } if of_page(view) => self.page_said(&json),
            WebEvent::Evaluated { request, ok, json } => self.evaluated(request, ok, &json),
            WebEvent::Request { view, task, url } => {
                if of_engine(view) {
                    self.serve_engine(task, &url);
                } else if of_page(view) {
                    self.tells.push(Tell::Serve { task, url });
                } else {
                    web.respond(task, 404, "{}", "");
                }
            }
            WebEvent::NavAsked { view, nav, url, kind, new_window } => {
                if of_page(view) {
                    self.tells.push(Tell::NavAsked { nav, url, kind, new_window });
                } else {
                    web.decide(nav, true);
                }
            }
            WebEvent::NavStarted { view } if of_page(view) => {
                self.hold_frames();
                self.tells.push(Tell::NavStarted);
            }
            WebEvent::NavCommitted { view, url } if of_page(view) => self.tells.push(Tell::NavCommitted { url }),
            WebEvent::NavInPage { view, url } if of_page(view) => {
                // page.goTo holds the frames before it can know that the entry is a place in the same document. No
                // document gets ready then, so no page.present comes.
                if self.screen.held {
                    self.present_page();
                }
                self.tells.push(Tell::NavInPage { url });
            }
            WebEvent::NavFinished { view } => {
                if of_page(view) {
                    self.tells.push(Tell::PageLoaded);
                } else if of_engine(view) {
                    if self.mode != Mode::Selftest {
                        let request = self.await_reply(Awaiting::EngineScript);
                        web.eval(view, World::Page, Eval::Run, self.sys.assets.text(Asset::EngineJs), request);
                    }
                } else {
                    self.worker_loaded(view);
                }
            }
            WebEvent::NavFailed { view, url } => {
                if of_page(view) {
                    // The document on screen stays.
                    if self.screen.held {
                        self.present_page();
                    }
                    self.tells.push(Tell::NavFailed { url });
                } else if !of_engine(view) {
                    self.worker_failed(view, &format!("tmdr: the worker page failed to load {url}"));
                }
            }
            WebEvent::ProcessGone { view } => {
                if of_page(view) {
                    web.reload(view);
                } else if of_engine(view) {
                    self.restart_engine();
                } else {
                    self.worker_failed(view, "tmdr: the worker's process ended");
                }
            }
            WebEvent::FdReady { token } => {
                if token == TTY_TOKEN {
                    self.terminal_readable();
                } else if self.sync.owns(token) {
                    self.sync.ready(self.sys.plat, web, token, &mut self.tells);
                }
            }
            WebEvent::PathChanged { token } => {
                if let Some(id) = self.watches.vnode(self.sys.plat, token) {
                    self.tell_changed(id);
                }
            }
            WebEvent::Signal { token } => self.signalled(token.0 as i32),
            WebEvent::Peeked { request, ok, shm, json } => self.peeked(request, ok, shm, &json),
            WebEvent::PageSaid { .. }
            | WebEvent::RequestStopped { .. }
            | WebEvent::NavStarted { .. }
            | WebEvent::NavCommitted { .. }
            | WebEvent::NavInPage { .. } => {}
        }
    }

    pub fn tell_changed(&mut self, id: WatchId) {
        let tell = Tell::FsChanged { id };
        if !self.tells.contains(&tell) {
            self.tells.push(tell);
        }
    }

    /// A new engine after its process ended: it holds nothing the files and the page's history cannot rebuild.
    pub fn restart_engine(&mut self) {
        let web = self.sys.web;
        if let Some(engine) = self.engine {
            web.close(engine);
        }
        self.engine_ready = false;
        self.ready_call = None;
        for worker in mem::take(&mut self.workers).into_values() {
            web.close(worker.view);
        }
        // The new engine listens on the same path. The editors notice that they are gone and connect again.
        self.sync.close(self.sys.plat, web, &mut self.tells);
        self.tells.clear();
        self.awaiting.retain(|_, what| !matches!(what, Awaiting::Engine(_) | Awaiting::WorkerInstalled { .. }));
        self.watches.clear(self.sys.plat);
        self.open_engine();
        if let Some(page) = self.page {
            web.reload(page);
        }
    }

    pub fn signalled(&mut self, signo: i32) {
        let code = match signo {
            SIGWINCH => return self.terminal_resized(),
            SIGTERM => 143,
            SIGHUP => 129,
            SIGINT => 130,
            _ => 1,
        };
        self.exit.get_or_insert(code);
    }

    /// Every event of this turn in one dispatch, once the engine is listening.
    pub fn flush_engine(&mut self) {
        let Some(engine) = self.engine.filter(|_| self.engine_ready && !self.tells.is_empty()) else { return };
        let events = encode_tells(&self.tells);
        self.tells.clear();
        if self.debug {
            self.sys.stdio.print_err(&format!("tmdr post: {}", text::head(&events, 300)));
        }
        self.sys.web.post(engine, &events);
    }

    /// Drains the web backend's queue.
    pub fn drain_web(&mut self) {
        while let Some(event) = self.looked_at.pop_front().or_else(|| self.sys.web.next_event()) {
            if self.debug {
                self.sys.stdio.print_err(&format!("tmdr event: {}", describe(&event)));
            }
            self.handle(event);
        }
    }
}

/// An event as the debug output shows it.
fn describe(event: &WebEvent) -> String {
    match event {
        WebEvent::Call { call, sync, json, .. } => format!("call {call} sync={sync} {}", text::head(json, 200)),
        WebEvent::PageSaid { json, .. } => format!("page said {json}"),
        WebEvent::Evaluated { request, ok, json } => format!("evaluated {request} ok={ok} {}", text::head(json, 200)),
        WebEvent::Request { view, task, url } => format!("request view={view} task={task} {url}"),
        WebEvent::RequestStopped { task } => format!("request stopped {task}"),
        WebEvent::NavAsked { view, url, .. } => format!("nav asked view={view} {url}"),
        WebEvent::NavStarted { view } => format!("nav started view={view}"),
        WebEvent::NavCommitted { view, url } => format!("nav committed view={view} {url}"),
        WebEvent::NavInPage { view, url } => format!("nav in page view={view} {url}"),
        WebEvent::NavFinished { view } => format!("nav finished view={view}"),
        WebEvent::NavFailed { view, url } => format!("nav failed view={view} {url}"),
        WebEvent::ProcessGone { view } => format!("process gone view={view}"),
        WebEvent::FdReady { token } => format!("fd ready {token}"),
        WebEvent::PathChanged { token } => format!("path changed {token}"),
        WebEvent::Signal { token } => format!("signal {token}"),
        WebEvent::Peeked { request, ok, shm, json } => format!("peeked {request} ok={ok} shm={shm} {json}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::syncsock::SYNC_LISTEN_TOKEN;
    use crate::sys::fake::Fake;

    #[test]
    fn the_page_url_of_a_path() {
        assert_eq!(md_url("/a b/c#d.md"), "md://local/a%20b/c%23d.md");
        assert_eq!(md_url("/x/é.md"), "md://local/x/%C3%A9.md");
        assert_eq!(percent_decode("/a%20b/%C3%A9"), "/a b/é");
        assert_eq!(percent_decode("%4a%4G%%41%4"), "J%4G%A%4");
    }

    #[test]
    fn a_new_engine_can_listen_for_editors_again() {
        let fake = Fake::default();
        let mut app = App::new(fake.sys(), Mode::Preview, "/a.md");
        app.open_views();
        app.sync.listen(&fake, &fake, "/s").unwrap();
        fake.accepts.borrow_mut().push_back(Fd(100));
        app.sync.ready(&fake, &fake, SYNC_LISTEN_TOKEN, &mut app.tells);

        app.handle(WebEvent::ProcessGone { view: app.engine.unwrap() });

        let calls = fake.calls();
        assert!(calls.contains(&"unlink /s".to_owned()), "{calls:?}");
        assert!(calls.contains(&"close 100".to_owned()), "the editor notices and connects again: {calls:?}");
        assert!(app.tells.is_empty(), "the new engine knows no editor yet: {:?}", app.tells);
        assert_eq!(app.sync.listen(&fake, &fake, "/s"), Ok(()));
    }

    #[test]
    fn a_new_engines_worker_is_not_mistaken_for_an_old_one() {
        let fake = Fake::default();
        let mut app = App::new(fake.sys(), Mode::Preview, "/a.md");
        app.open_views();
        app.open_worker(WorkerId(1), "mermaid", CallId(5));
        let old = app.workers[&WorkerId(1)].view;
        app.handle(WebEvent::NavFinished { view: old });
        let asked = *app.awaiting.last_key_value().unwrap().0;

        app.handle(WebEvent::ProcessGone { view: app.engine.unwrap() });
        assert!(fake.calls().contains(&format!("close view {}", old.0)));

        app.open_worker(WorkerId(1), "mermaid", CallId(6));
        app.handle(WebEvent::Evaluated { request: asked, ok: true, json: "null".to_owned() });
        assert_eq!(app.workers[&WorkerId(1)].state, WorkerState::Loading { call: CallId(6) });
    }

    #[test]
    fn a_worker_whose_script_fails_is_answered_once() {
        let fake = Fake::default();
        let mut app = App::new(fake.sys(), Mode::Preview, "/a.md");
        app.open_worker(WorkerId(1), "mermaid", CallId(5));
        let view = app.workers[&WorkerId(1)].view;
        app.handle(WebEvent::NavFinished { view });
        let request = *app.awaiting.last_key_value().unwrap().0;

        app.handle(WebEvent::Evaluated { request, ok: false, json: "no".to_owned() });

        let calls = fake.calls();
        let replies: Vec<&String> = calls.iter().filter(|call| call.starts_with("reply 5")).collect();
        assert_eq!(replies, [r#"reply 5 Err("tmdr: the 1 worker's script failed: no")"#]);
        assert!(calls.contains(&format!("close view {}", view.0)) && app.workers.is_empty());
    }
}
