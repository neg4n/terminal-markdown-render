//! The engine's calls (Calls and SyncCalls of protocol.ts), each answered here.

#![expect(unused_variables, reason = "not ported yet")]

use std::borrow::Cow;

use super::json::BadCall;
use crate::app::App;
use crate::hostfs::FsFailure;
use crate::sys::CallId;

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
    todo!("bridge.blood answer")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_op_has_its_protocol_name_once() {
        for op in ALL_OPS {
            assert_eq!(op_of(op.name()), Some(op));
        }
        assert_eq!(op_of("nope"), None);
        assert!(Op::FsExists.blocking() && !Op::FsStat.blocking());
    }
}
