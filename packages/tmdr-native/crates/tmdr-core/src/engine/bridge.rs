//! The engine's calls (Calls and SyncCalls of protocol.ts), each answered here.

use std::borrow::Cow;

use super::json::{BadCall, jbool, jstr, jstrs, parse_call};
use super::selftest::selftest_editor;
use crate::app::{App, Awaiting, Mode, WorkerId, WorkerState};
use crate::hostfs::{FsFailure, WatchId, WatchKind, fs_exists, fs_mkdir, fs_readdir, fs_realpath, fs_stat, fs_unlink};
use crate::syncsock::ClientId;
use crate::sys::{CallId, Eval, NavId, TaskId, World};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Ready,
    Listening,
    Log,
    Quit,
    DumpWrite,
    FsStat,
    FsLstat,
    FsWatchDir,
    FsWatchFile,
    FsUnwatch,
    PageEval,
    PageLoad,
    PageReload,
    PageGoTo,
    PagePresent,
    NavDecide,
    ServeHtml,
    ServeFile,
    ServeStopped,
    WorkerOpen,
    WorkerEval,
    WorkerClose,
    SyncListen,
    SyncSend,
    SyncDrop,
    SyncClose,
    KeysTable,
    SchemeSet,
    TitleSet,
    ClipboardWrite,
    OpenExternal,
    OpenReveal,
    FsExists,
    FsStatSync,
    FsRealpath,
    FsReaddir,
    FsMkdir,
    FsUnlink,
    HistoryGet,
    ProcAlive,
}

/// Every op, in protocol.ts's order.
pub const ALL_OPS: [Op; 40] = [
    Op::Ready,
    Op::Listening,
    Op::Log,
    Op::Quit,
    Op::DumpWrite,
    Op::FsStat,
    Op::FsLstat,
    Op::FsWatchDir,
    Op::FsWatchFile,
    Op::FsUnwatch,
    Op::PageEval,
    Op::PageLoad,
    Op::PageReload,
    Op::PageGoTo,
    Op::PagePresent,
    Op::NavDecide,
    Op::ServeHtml,
    Op::ServeFile,
    Op::ServeStopped,
    Op::WorkerOpen,
    Op::WorkerEval,
    Op::WorkerClose,
    Op::SyncListen,
    Op::SyncSend,
    Op::SyncDrop,
    Op::SyncClose,
    Op::KeysTable,
    Op::SchemeSet,
    Op::TitleSet,
    Op::ClipboardWrite,
    Op::OpenExternal,
    Op::OpenReveal,
    Op::FsExists,
    Op::FsStatSync,
    Op::FsRealpath,
    Op::FsReaddir,
    Op::FsMkdir,
    Op::FsUnlink,
    Op::HistoryGet,
    Op::ProcAlive,
];

impl Op {
    /// The op's name in protocol.ts.
    pub fn name(self) -> &'static str {
        match self {
            Op::Ready => "ready",
            Op::Listening => "listening",
            Op::Log => "log",
            Op::Quit => "quit",
            Op::DumpWrite => "dump.write",
            Op::FsStat => "fs.stat",
            Op::FsLstat => "fs.lstat",
            Op::FsWatchDir => "fs.watchDir",
            Op::FsWatchFile => "fs.watchFile",
            Op::FsUnwatch => "fs.unwatch",
            Op::PageEval => "page.eval",
            Op::PageLoad => "page.load",
            Op::PageReload => "page.reload",
            Op::PageGoTo => "page.goTo",
            Op::PagePresent => "page.present",
            Op::NavDecide => "nav.decide",
            Op::ServeHtml => "serve.html",
            Op::ServeFile => "serve.file",
            Op::ServeStopped => "serve.stopped",
            Op::WorkerOpen => "worker.open",
            Op::WorkerEval => "worker.eval",
            Op::WorkerClose => "worker.close",
            Op::SyncListen => "sync.listen",
            Op::SyncSend => "sync.send",
            Op::SyncDrop => "sync.drop",
            Op::SyncClose => "sync.close",
            Op::KeysTable => "keys.table",
            Op::SchemeSet => "scheme.set",
            Op::TitleSet => "title.set",
            Op::ClipboardWrite => "clipboard.write",
            Op::OpenExternal => "open.external",
            Op::OpenReveal => "open.reveal",
            Op::FsExists => "fs.exists",
            Op::FsStatSync => "fs.statSync",
            Op::FsRealpath => "fs.realpath",
            Op::FsReaddir => "fs.readdir",
            Op::FsMkdir => "fs.mkdir",
            Op::FsUnlink => "fs.unlink",
            Op::HistoryGet => "history.get",
            Op::ProcAlive => "proc.alive",
        }
    }

    /// Whether the op is one of SyncCalls (answered through prompt()).
    pub fn blocking(self) -> bool {
        matches!(
            self,
            Op::FsExists
                | Op::FsStatSync
                | Op::FsRealpath
                | Op::FsReaddir
                | Op::FsMkdir
                | Op::FsUnlink
                | Op::HistoryGet
                | Op::ProcAlive
        )
    }
}

pub fn op_of(name: &str) -> Option<Op> {
    ALL_OPS.into_iter().find(|op| op.name() == name)
}

/// What becomes of a call: its result as JSON, why it failed, or an answer that comes later.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reply {
    Ok(Cow<'static, str>),
    Err(String),
    Later,
}

impl Reply {
    pub const NULL: Reply = Reply::Ok(Cow::Borrowed("null"));
}

impl From<BadCall> for Reply {
    fn from(why: BadCall) -> Reply {
        Reply::Err(why.to_string())
    }
}

impl From<FsFailure> for Reply {
    fn from(why: FsFailure) -> Reply {
        Reply::Err(why.to_string())
    }
}

/// Answers one call from the engine now, or remembers it until the page, a worker or the terminal answers.
pub fn answer(app: &mut App<'_>, call: CallId, json: &str) {
    let reply = answer_call(app, call, json).unwrap_or_else(|refused| refused);
    match &reply {
        Reply::Ok(result) => app.sys.web.reply(call, Ok(result)),
        Reply::Err(message) => app.sys.web.reply(call, Err(message)),
        Reply::Later => {}
    }
}

/// The reply; as the error, one that a bad call or a failed file operation cut short.
fn answer_call(app: &mut App<'_>, call: CallId, json: &str) -> Result<Reply, Reply> {
    let m = parse_call(json)?;
    let Some(op) = op_of(&m.op) else { return Err(Reply::Err(format!("tmdr: no such call: {}", m.op))) };
    let (web, plat) = (app.sys.web, app.sys.plat);
    let no_page = || Reply::Err("tmdr: no page view".to_owned());
    match op {
        Op::Ready => {
            app.ready_call = Some(call);
            app.answer_ready();
            return Ok(Reply::Later);
        }
        // The events held since start-up go out at the end of this turn, in order.
        Op::Listening => app.engine_ready = true,
        Op::Log => app.log(&m.str_arg(0)?),
        Op::Quit => app.exit = Some(m.u64_arg(0)? as u8),
        Op::DumpWrite => {
            let html = m.str_arg(0)?;
            if app.mode == Mode::Dump {
                // The exit code comes with the engine's quit call: 1 for a notice page.
                app.sys.stdio.print_out(&html);
            } else {
                app.dumped = html;
            }
        }
        Op::FsStat | Op::FsStatSync => return Ok(Reply::Ok(fs_stat(plat, &m.str_arg(0)?, true)?.json().into())),
        Op::FsLstat => return Ok(Reply::Ok(fs_stat(plat, &m.str_arg(0)?, false)?.json().into())),
        Op::FsWatchDir => {
            let (id, path) = (WatchId(m.u64_arg(0)? as u32), m.str_arg(1)?);
            app.watches.add(plat, id, WatchKind::Dir, &path, 0.0, web.now_ms());
        }
        Op::FsWatchFile => {
            let interval = if m.args.len() > 2 { m.num_arg(2)? } else { 100.0 };
            let (id, path) = (WatchId(m.u64_arg(0)? as u32), m.str_arg(1)?);
            app.watches.add(plat, id, WatchKind::File, &path, interval.max(5.0), web.now_ms());
        }
        Op::FsUnwatch => app.watches.remove(plat, WatchId(m.u64_arg(0)? as u32)),
        Op::PageEval => {
            let page = app.page.ok_or_else(no_page)?;
            let script = m.str_arg(0)?;
            let request = app.await_reply(Awaiting::Engine(call));
            web.eval(page, World::Isolated, Eval::Answer, &script, request);
            return Ok(Reply::Later);
        }
        Op::PageLoad => {
            let page = app.page.ok_or_else(no_page)?;
            let url = m.str_arg(0)?;
            app.hold_frames();
            web.load_url(page, &url);
        }
        Op::PageReload => {
            if let Some(page) = app.page {
                app.hold_frames();
                web.reload(page);
            }
        }
        Op::PageGoTo => {
            let went = match app.page {
                Some(page) => web.go_to(page, m.u64_arg(0)? as u32),
                None => false,
            };
            if !went {
                return Err(Reply::Err(format!("tmdr: no history entry {}", m.raw(0))));
            }
            app.hold_frames();
        }
        // Ordered after the engine's page.eval calls for the same document (its tabs), so the next snapshot, which
        // WebKit takes after those scripts ran, shows the document as it is meant to be seen.
        Op::PagePresent => app.present_page(),
        Op::NavDecide => web.decide(NavId(m.u64_arg(0)?), m.bool_arg(1)?),
        Op::ServeHtml => {
            let task = TaskId(m.u64_arg(0)?);
            let status = m.u64_arg(1)? as u32;
            web.respond(task, status, m.raw(2), &m.str_arg(3)?);
        }
        Op::ServeFile => web.respond_file(TaskId(m.u64_arg(0)?), &m.str_arg(1)?),
        Op::ServeStopped => web.respond(TaskId(m.u64_arg(0)?), 404, "{}", ""),
        Op::WorkerOpen => return Ok(app.open_worker(WorkerId(m.u64_arg(0)? as u32), &m.str_arg(1)?, call)),
        Op::WorkerEval => {
            let id = WorkerId(m.u64_arg(0)? as u32);
            let Some(w) = app.workers.get(&id) else { return Err(Reply::Err(format!("tmdr: no worker {id}"))) };
            if w.state != WorkerState::Ready {
                return Err(Reply::Err(format!("tmdr: worker {id} is not ready")));
            }
            let (view, script) = (w.view, m.str_arg(1)?);
            let request = app.await_reply(Awaiting::Engine(call));
            web.eval(view, World::Page, Eval::Answer, &script, request);
            return Ok(Reply::Later);
        }
        Op::WorkerClose => app.close_worker(WorkerId(m.u64_arg(0)? as u32)),
        Op::SyncListen => {
            let path = m.str_arg(0)?;
            if let Err(errno) = app.sync.listen(plat, web, &path) {
                return Err(FsFailure { errno, syscall: "listen", path }.into());
            }
            if app.mode == Mode::Selftest {
                app.test_client = selftest_editor(plat, &path);
            }
        }
        Op::SyncSend => {
            let client = if m.raw(0) == "null" { None } else { Some(ClientId(m.u64_arg(0)? as u32)) };
            app.sync.send(plat, web, client, &m.str_arg(1)?, &mut app.tells);
        }
        Op::SyncDrop => app.sync.drop_client(plat, web, ClientId(m.u64_arg(0)? as u32), &mut app.tells),
        Op::SyncClose => app.sync.close(plat, web, &mut app.tells),
        Op::KeysTable => app.keys.replace(m.raw(0)).map_err(|why| Reply::Err(why.to_string()))?,
        Op::SchemeSet => {
            app.dark = m.str_arg(0)? == "dark";
            if let Some(page) = app.page {
                web.set_dark(page, app.dark);
            }
        }
        Op::TitleSet => app.set_title(&m.str_arg(0)?),
        Op::ClipboardWrite => app.copy_text(&m.str_arg(0)?),
        Op::OpenExternal => {
            let url = m.str_arg(0)?;
            if app.mode == Mode::Selftest {
                app.log(&format!("open.external {url}"));
            } else if plat.open_url(&url).is_err() {
                return Err(Reply::Err(format!("tmdr: could not open {url}")));
            }
        }
        Op::OpenReveal => {
            let path = m.str_arg(0)?;
            if app.mode == Mode::Selftest {
                app.log(&format!("open.reveal {path}"));
            } else {
                let _ = plat.reveal(&path);
            }
        }
        Op::FsExists => return Ok(Reply::Ok(jbool(fs_exists(plat, &m.str_arg(0)?)).into())),
        Op::FsRealpath => return Ok(Reply::Ok(jstr(&fs_realpath(plat, &m.str_arg(0)?)?).into())),
        Op::FsReaddir => return Ok(Reply::Ok(jstrs(&fs_readdir(plat, &m.str_arg(0)?)?).into())),
        Op::FsMkdir => {
            let mode = if m.args.len() > 1 { m.u64_arg(1)? as u32 } else { 0o777 };
            fs_mkdir(plat, &m.str_arg(0)?, mode)?;
        }
        Op::FsUnlink => fs_unlink(plat, &m.str_arg(0)?)?,
        Op::HistoryGet => return Ok(Reply::Ok(app.history_json().into())),
        Op::ProcAlive => {
            let pid = m.num_arg(0)?;
            let alive = (1.0..2147483647.0).contains(&pid) && plat.alive(pid as i32);
            return Ok(Reply::Ok(jbool(alive).into()));
        }
    }
    Ok(Reply::NULL)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys::ViewId;
    use crate::sys::fake::Fake;

    #[test]
    fn a_call_without_its_arguments_leaves_nothing_behind() {
        let fake = Fake::default();
        let mut app = App::new(fake.sys(), Mode::Preview, "/a.md");
        app.page = Some(ViewId(1));
        for op in ["page.eval", "page.load"] {
            answer(&mut app, CallId(1), &format!(r#"{{"op":"{op}","args":[]}}"#));
            assert!(fake.calls().iter().all(|call| call.starts_with("reply 1 Err")), "{op}");
            assert!(app.awaiting.is_empty() && !app.screen.held, "{op}");
        }
    }

    #[test]
    fn every_op_has_its_protocol_name_once() {
        for op in ALL_OPS {
            assert_eq!(op_of(op.name()), Some(op));
        }
        assert_eq!(op_of("nope"), None);
        assert!(Op::FsExists.blocking() && !Op::FsStat.blocking());
    }
}
