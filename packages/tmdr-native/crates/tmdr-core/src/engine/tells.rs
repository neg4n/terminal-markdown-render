//! What the runtime tells the engine: the events of protocol.ts, sent in one dispatch at the end of a turn.

#![expect(unused_variables, reason = "not ported yet")]

use crate::app::WorkerId;
use crate::hostfs::WatchId;
use crate::syncsock::ClientId;
use crate::sys::{NavId, NavKind, TaskId};
use crate::term::Rgb;

/// The terminal's colours; none for one it did not report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Colors {
    pub foreground: Option<Rgb>,
    pub background: Option<Rgb>,
    pub palette: [Option<Rgb>; 16],
}

impl Colors {
    pub const UNREPORTED: Colors = Colors { foreground: None, background: None, palette: [None; 16] };

    /// GitHub Light, the colours of a light terminal: what the modes without a terminal get.
    pub fn light() -> Colors {
        todo!("tells.blood Colors.light")
    }

    /// TerminalColors of protocol.ts.
    pub fn json(&self) -> String {
        todo!("tells.blood Colors.json")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tell {
    Serve {
        task: TaskId,
        url: String,
    },
    NavAsked {
        nav: NavId,
        url: String,
        kind: NavKind,
        new_window: bool,
    },
    NavStarted,
    NavCommitted {
        url: String,
    },
    NavFailed {
        url: String,
    },
    NavInPage {
        url: String,
    },
    PageReady {
        url: String,
    },
    PageLoaded,
    PageRestored {
        url: String,
    },
    /// "older" or "newer".
    Command {
        command: &'static str,
    },
    /// "rawKeyDown", "mouseUp" or "mouseWheel".
    Input {
        kind: &'static str,
    },
    ColorsChanged {
        colors: Colors,
    },
    FsChanged {
        id: WatchId,
    },
    SyncConnected {
        client: ClientId,
    },
    SyncLine {
        client: ClientId,
        line: String,
    },
    SyncClosed {
        client: ClientId,
    },
    WorkerGone {
        id: WorkerId,
    },
}

/// Every event name the runtime can send, for the self-test's comparison with protocol.ts.
pub const TELL_NAMES: [&str; 17] = [
    "serve",
    "nav.asked",
    "nav.started",
    "nav.committed",
    "nav.failed",
    "nav.inPage",
    "page.ready",
    "page.loaded",
    "page.restored",
    "command",
    "input",
    "colors",
    "fs.changed",
    "sync.connected",
    "sync.line",
    "sync.closed",
    "worker.gone",
];

impl Tell {
    /// The event's name in protocol.ts.
    pub fn name(&self) -> &'static str {
        todo!("tells.blood Tell.name")
    }

    pub fn payload(&self) -> String {
        todo!("tells.blood Tell.payload")
    }
}

/// `[{"event":..,"payload":..},..]`, the argument of `__tmdr.dispatch`.
pub fn encode_tells(tells: &[Tell]) -> String {
    todo!("tells.blood encode_tells")
}
