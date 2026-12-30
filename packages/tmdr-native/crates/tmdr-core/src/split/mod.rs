//! Opening the preview in a new pane: `--split`, or a stdout that is not a terminal. As src/cli.ts does with pixel's
//! terminal module: recognise the terminal from the environment, find the pane this command runs in, and split it
//! with a command that re-runs this binary on the file. Rex, tmux and WezTerm are here; kitty, cmux, herdr, tty7,
//! supacode and thurm in `cli`; iTerm2 and Ghostty, which are driven through osascript, in `script`.

#![expect(unused_variables, reason = "not ported yet")]

pub mod cli;
pub mod script;

use std::collections::HashMap;

use crate::cli::Direction;
use crate::engine::json::{BadJson, Json};
use crate::sys::{Env, Plat, Process, Sys};

/// The terminals pixel's detect() recognises, in the order it tries them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaneHost {
    Herdr,
    Tmux,
    Tty7,
    Rex,
    Wezterm,
    Kitty,
    Cmux,
    Supacode,
    Thurm,
    Iterm2,
    Ghostty,
    Vscode,
}

impl PaneHost {
    /// The name pixel gives the terminal, as messages show it.
    pub fn name(self) -> &'static str {
        match self {
            PaneHost::Herdr => "herdr",
            PaneHost::Tmux => "tmux",
            PaneHost::Tty7 => "tty7",
            PaneHost::Rex => "rex",
            PaneHost::Wezterm => "wezterm",
            PaneHost::Kitty => "kitty",
            PaneHost::Cmux => "cmux",
            PaneHost::Supacode => "supacode",
            PaneHost::Thurm => "thurm",
            PaneHost::Iterm2 => "iterm2",
            PaneHost::Ghostty => "ghostty",
            PaneHost::Vscode => "vscode",
        }
    }
}

/// The process's environment as it was when the command started.
#[derive(Clone, Debug, Default)]
pub struct EnvView {
    pub vars: HashMap<String, String>,
}

impl EnvView {
    pub fn of_process(env: &dyn Env) -> EnvView {
        EnvView { vars: env.vars().into_iter().collect() }
    }

    /// A variable, or "" when it is not there.
    pub fn get(&self, name: &str) -> &str {
        self.vars.get(name).map_or("", String::as_str)
    }

    /// JavaScript's truthiness of `env.NAME`.
    pub fn set(&self, name: &str) -> bool {
        !self.get(name).is_empty()
    }

    /// `env.NAME !== undefined`: present, even when empty (what `??` tests).
    pub fn has(&self, name: &str) -> bool {
        self.vars.contains_key(name)
    }

    /// `env.NAME ?? fallback`.
    pub fn or<'a>(&'a self, name: &str, fallback: &'a str) -> &'a str {
        self.vars.get(name).map_or(fallback, String::as_str)
    }
}

/// pixel's detect(): the first terminal whose test the environment passes.
pub fn detect_terminal(env: &EnvView) -> Option<PaneHost> {
    todo!("split.blood detect_terminal")
}

/// Why no pane opened: the message cli.ts would print.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct CannotSplit {
    pub message: String,
}

impl CannotSplit {
    pub fn new(message: impl Into<String>) -> CannotSplit {
        CannotSplit { message: message.into() }
    }

    pub fn not_this_pane(host: PaneHost) -> CannotSplit {
        CannotSplit::new(format!("could not work out which {} pane this is", host.name()))
    }
}

/// A terminal's command line that failed. `message` is what Node's execFile error would say.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ToolFailed {
    pub message: String,
    pub stdout: String,
    pub stderr: String,
    /// A signal ended it. A run whose time was up says `spawn <bin> EIO` instead, and this is false.
    pub timed_out: bool,
}

impl From<ToolFailed> for CannotSplit {
    fn from(failed: ToolFailed) -> CannotSplit {
        CannotSplit { message: failed.message }
    }
}

/// How long pixel's shellIn gives a command.
pub const TOOL_TIMEOUT_MS: u32 = 8000;

/// Runs a terminal's command line, `input` on its stdin when there is one, and answers its stdout, as pixel's shellIn
/// does: execFile with an 8 s timeout.
pub fn run_tool(process: &dyn Process, bin: &str, args: &[&str], input: Option<&str>) -> Result<String, ToolFailed> {
    todo!("split.blood exec_tool and run_tool")
}

/// cli.ts callerTty: the first tty up the process tree, from ps.
pub fn caller_tty(plat: &dyn Plat, process: &dyn Process) -> Option<String> {
    todo!("split.blood caller_tty")
}

/// String(x) for a JavaScript number.
pub fn js_number(x: f64) -> String {
    todo!("split.blood js_number")
}

/// String(value) for a JSON value as JavaScript would print it; null for null.
pub fn js_text(value: Json<'_>) -> Result<Option<String>, BadJson> {
    todo!("split.blood js_text")
}

/// `obj[key]` as text, or null when it is missing or null.
pub fn js_field(value: Json<'_>, key: &str) -> Result<Option<String>, BadJson> {
    todo!("split.blood js_field")
}

/// The value is a string that JavaScript reads as true.
pub fn js_truthy(value: Option<&str>) -> bool {
    todo!("split.blood js_truthy")
}

/// What JSON.parse throws for text it cannot read. Exact for empty text and for a bad first character; for an error
/// further in, V8 names the position, which this does not.
pub fn json_parse_message(text: &str) -> String {
    todo!("split.blood json_parse_message")
}

/// pixel's shellQuote: words of safe characters as they are, the rest in single quotes.
pub fn shell_quote(argv: &[&str]) -> String {
    todo!("split.blood shell_quote")
}

/// The string values of every `"key": "..."` in a JSON text, at any depth.
pub fn json_strings_of(json: &str, key: &str) -> Vec<String> {
    todo!("split.blood json_strings_of")
}

/// One --split: the environment, the command for the new pane, where it goes and how big, and the caller's tty.
#[derive(Clone, Debug)]
pub struct PaneAsk {
    pub env: EnvView,
    pub command: Vec<String>,
    pub direction: Direction,
    pub size: Option<f64>,
    pub tty: Option<String>,
}

/// Opens `command` in a new pane next to the one this process runs in.
pub fn open_pane(
    sys: Sys<'_>,
    env: EnvView,
    command: Vec<String>,
    direction: Direction,
    size: Option<f64>,
) -> Result<(), CannotSplit> {
    todo!("split.blood open_pane")
}

/// tmux says that it passes no images through.
pub fn tmux_passthrough_off(process: &dyn Process, env: &EnvView) -> bool {
    todo!("split.blood tmux_passthrough_off")
}
