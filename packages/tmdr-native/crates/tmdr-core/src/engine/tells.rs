//! What the runtime tells the engine: the events of protocol.ts, sent in one dispatch at the end of a turn.

use super::json::{jbool, jstr};
use crate::app::WorkerId;
use crate::hostfs::WatchId;
use crate::syncsock::ClientId;
use crate::sys::{NavId, NavKind, TaskId};
use crate::term::Rgb;

/// The terminal's colours, the `TerminalColors` of protocol.ts. None is a colour the terminal did not report, `null` on
/// the wire, which the engine's makeTheme replaces with pixel's fallback, as in Electron.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Colors {
    pub foreground: Option<Rgb>,
    pub background: Option<Rgb>,
    pub palette: [Option<Rgb>; 16],
}

impl Colors {
    /// No colour reported: what a round of colour queries starts from.
    pub const UNREPORTED: Colors = Colors { foreground: None, background: None, palette: [None; 16] };

    /// GitHub Light, the colours of a light terminal: what the modes without a terminal get.
    pub fn light() -> Colors {
        Colors {
            foreground: Some(Rgb(0x1f2328)),
            background: Some(Rgb(0xffffff)),
            palette: [
                0x24292f, 0xcf222e, 0x116329, 0x4d2d00, 0x0969da, 0x8250df, 0x1b7c83, 0x6e7781, 0x57606a, 0xa40e26,
                0x1a7f37, 0x633c01, 0x218bff, 0xa475f9, 0x3192aa, 0x8c959f,
            ]
            .map(|rgb| Some(Rgb(rgb))),
        }
    }

    /// TerminalColors of protocol.ts.
    pub fn json(&self) -> String {
        format!(
            "{{\"foreground\":{},\"background\":{},\"palette\":[{}]}}",
            jcolor(self.foreground),
            jcolor(self.background),
            self.palette.map(jcolor).join(","),
        )
    }
}

/// A colour as JSON: null when it was not reported.
fn jcolor(c: Option<Rgb>) -> String {
    c.map_or_else(|| "null".to_owned(), |rgb| format!("\"{rgb}\""))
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
        match self {
            Tell::Serve { .. } => "serve",
            Tell::NavAsked { .. } => "nav.asked",
            Tell::NavStarted => "nav.started",
            Tell::NavCommitted { .. } => "nav.committed",
            Tell::NavFailed { .. } => "nav.failed",
            Tell::NavInPage { .. } => "nav.inPage",
            Tell::PageReady { .. } => "page.ready",
            Tell::PageLoaded => "page.loaded",
            Tell::PageRestored { .. } => "page.restored",
            Tell::Command { .. } => "command",
            Tell::Input { .. } => "input",
            Tell::ColorsChanged { .. } => "colors",
            Tell::FsChanged { .. } => "fs.changed",
            Tell::SyncConnected { .. } => "sync.connected",
            Tell::SyncLine { .. } => "sync.line",
            Tell::SyncClosed { .. } => "sync.closed",
            Tell::WorkerGone { .. } => "worker.gone",
        }
    }

    pub fn payload(&self) -> String {
        match self {
            Tell::Serve { task, url } => format!("{{\"task\":{task},\"url\":{}}}", jstr(url)),
            Tell::NavAsked { nav, url, kind, new_window } => format!(
                "{{\"nav\":{nav},\"url\":{},\"kind\":\"{}\",\"newWindow\":{}}}",
                jstr(url),
                kind.name(),
                jbool(*new_window),
            ),
            Tell::NavStarted | Tell::PageLoaded => "{}".to_owned(),
            Tell::NavCommitted { url }
            | Tell::NavFailed { url }
            | Tell::NavInPage { url }
            | Tell::PageReady { url }
            | Tell::PageRestored { url } => format!("{{\"url\":{}}}", jstr(url)),
            Tell::Command { command } => format!("{{\"command\":{}}}", jstr(command)),
            Tell::Input { kind } => format!("{{\"kind\":{}}}", jstr(kind)),
            Tell::ColorsChanged { colors } => colors.json(),
            Tell::FsChanged { id } => format!("{{\"id\":{}}}", id.0),
            Tell::SyncConnected { client } | Tell::SyncClosed { client } => format!("{{\"client\":{client}}}"),
            Tell::SyncLine { client, line } => format!("{{\"client\":{client},\"line\":{}}}", jstr(line)),
            Tell::WorkerGone { id } => format!("{{\"id\":{id}}}"),
        }
    }
}

/// `[{"event":..,"payload":..},..]`, the argument of `__tmdr.dispatch`.
pub fn encode_tells(tells: &[Tell]) -> String {
    let mut out = String::from("[");
    for (i, tell) in tells.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"event\":\"");
        out.push_str(tell.name());
        out.push_str("\",\"payload\":");
        out.push_str(&tell.payload());
        out.push('}');
    }
    out.push(']');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_the_terminal_did_not_report_are_null() {
        let mut c = Colors::UNREPORTED;
        c.palette[12] = Some(Rgb(0x7aa6da));
        c.background = Some(Rgb(0x131313));
        let nulls = "null,null,null,null,null,null,null,null,null,null,null,null";
        assert_eq!(
            c.json(),
            format!(r##"{{"foreground":null,"background":"#131313","palette":[{nulls},"#7aa6da",null,null,null]}}"##)
        );
    }

    #[test]
    fn events_on_the_wire() {
        let tells = [
            Tell::Serve { task: TaskId(4), url: "md://local/a.md".to_owned() },
            Tell::NavStarted,
            Tell::Input { kind: "mouseUp" },
        ];
        assert_eq!(
            encode_tells(&tells),
            r#"[{"event":"serve","payload":{"task":4,"url":"md://local/a.md"}},{"event":"nav.started","payload":{}},{"event":"input","payload":{"kind":"mouseUp"}}]"#
        );
    }
}
