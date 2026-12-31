//! Opening the preview in a new pane: `--split`, or a stdout that is not a terminal. As src/cli.ts does with pixel's
//! terminal module: recognise the terminal from the environment, find the pane this command runs in, and split it
//! with a command that re-runs this binary on the file. Rex, tmux and WezTerm are here; kitty, cmux, herdr, tty7,
//! supacode and thurm in `cli`; iTerm2 and Ghostty, which are driven through osascript, in `script`.

pub mod cli;
#[cfg(test)]
mod fake;
pub mod script;

use std::collections::HashMap;
use std::io::ErrorKind;

use crate::cli::Direction;
use crate::engine::json::{BadJson, Json, JsonKind, jnum, jstr};
use crate::sys::{Assets, Env, Exit, Plat, Process, Stdio};
use crate::term::session::TMUX_MESSAGE;
use crate::text;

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
    let program = env.get("TERM_PROGRAM");
    let term = env.get("TERM");
    if env.set("HERDR_PANE_ID") {
        Some(PaneHost::Herdr)
    } else if env.set("TMUX") {
        Some(PaneHost::Tmux)
    } else if env.set("TTY7_PANE") || program == "tty7" {
        Some(PaneHost::Tty7)
    } else if env.set("REX_BLOCK") || program == "rex" {
        Some(PaneHost::Rex)
    } else if program == "WezTerm" || env.set("WEZTERM_PANE") {
        Some(PaneHost::Wezterm)
    } else if term.contains("kitty") || env.set("KITTY_WINDOW_ID") || env.set("KITTY_PID") {
        Some(PaneHost::Kitty)
    } else if env.set("CMUX_SURFACE_ID") {
        Some(PaneHost::Cmux)
    } else if env.set("SUPACODE_SURFACE_ID") || program == "supacode" {
        Some(PaneHost::Supacode)
    } else if env.set("THURM_PANE_ID") && !env.set("GHOSTTY_RESOURCES_DIR") {
        Some(PaneHost::Thurm)
    } else if env.set("ITERM_SESSION_ID") && (program.is_empty() || program == "iTerm.app") {
        Some(PaneHost::Iterm2)
    } else if term.contains("ghostty") || program == "ghostty" || env.set("GHOSTTY_RESOURCES_DIR") {
        Some(PaneHost::Ghostty)
    } else if program == "vscode" || env.set("VSCODE_INJECTION") {
        Some(PaneHost::Vscode)
    } else {
        None
    }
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
    /// Its time was up, or a signal ended it.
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
/// does: execFile with an 8 s timeout. Failures read as Node's execFile errors do, since cli.ts prints those messages
/// as they are.
pub fn run_tool(process: &dyn Process, bin: &str, args: &[&str], input: Option<&str>) -> Result<String, ToolFailed> {
    let (stdout, stderr, timed_out) = match process.run(bin, args, input, TOOL_TIMEOUT_MS) {
        Ok(out) if out.exit == Exit::Code(0) => return Ok(out.stdout),
        Ok(out) => (out.stdout, out.stderr, matches!(out.exit, Exit::Signal(_))),
        Err(error) if error.kind() == ErrorKind::TimedOut => (String::new(), String::new(), true),
        Err(error) => {
            let code = match error.kind() {
                ErrorKind::NotFound => "ENOENT",
                ErrorKind::PermissionDenied => "EACCES",
                _ => "EIO",
            };
            let message = format!("spawn {bin} {code}");
            return Err(ToolFailed { message, stdout: String::new(), stderr: String::new(), timed_out: false });
        }
    };
    let line = [&[bin], args].concat().join(" ");
    Err(ToolFailed { message: format!("Command failed: {line}\n{stderr}"), stdout, stderr, timed_out })
}

/// cli.ts callerTty: the first tty up the process tree, from ps.
pub fn caller_tty(plat: &dyn Plat, process: &dyn Process) -> Option<String> {
    let mut pid = i64::from(plat.pid());
    for _hop in 0..30 {
        if pid <= 1 {
            break;
        }
        let listed = run_tool(process, "ps", &["-o", "ppid=,tty=", "-p", &pid.to_string()], None).ok()?;
        let mut words = text::words(&listed);
        let parent = words.next()?;
        if let Some(tty) = words.next().filter(|tty| *tty != "??" && *tty != "?") {
            return Some(format!("/dev/{tty}"));
        }
        pid = parent.parse().ok()?;
    }
    None
}

/// String(x) for a JavaScript number.
pub fn js_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_owned();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    if x == x.round() && x.abs() < 1e21 {
        return (x as i64).to_string();
    }
    let text = text::float(x);
    match text.split_once('e') {
        Some((digits, power)) if !power.starts_with('-') => format!("{digits}e+{power}"),
        _ => text,
    }
}

/// String(value) for a JSON value as JavaScript would print it; null for null.
pub fn js_text(value: Json<'_>) -> Result<Option<String>, BadJson> {
    Ok(match value.kind() {
        JsonKind::Str => Some(value.as_str()?),
        JsonKind::Number => Some(js_number(value.as_f64()?)),
        JsonKind::Bool => Some(value.as_bool()?.to_string()),
        JsonKind::Null => None,
        JsonKind::Object => Some("[object Object]".to_owned()),
        JsonKind::Array => Some(value.raw().to_owned()),
    })
}

/// `obj[key]` as text, or null when it is missing or null.
pub fn js_field(value: Json<'_>, key: &str) -> Result<Option<String>, BadJson> {
    if value.kind() != JsonKind::Object {
        return Ok(None);
    }
    value.field(key)?.map_or(Ok(None), js_text)
}

/// The value is a string that JavaScript reads as true.
pub fn js_truthy(value: Option<&str>) -> bool {
    value.is_some_and(|text| !matches!(text, "" | "0" | "false" | "NaN"))
}

/// What JSON.parse throws for text it cannot read. Exact for empty text and for a bad first character; for an error
/// further in, V8 names the position, which this does not.
pub fn json_parse_message(text: &str) -> String {
    match text::trim(text).chars().next() {
        None => "Unexpected end of JSON input".to_owned(),
        Some(first) => format!("Unexpected token '{first}', \"{text}\" is not valid JSON"),
    }
}

/// pixel's shellQuote: words of safe characters as they are, the rest in single quotes.
pub fn shell_quote<S: AsRef<str>>(argv: &[S]) -> String {
    let safe = |b: u8| b.is_ascii_alphanumeric() || b"_-./:=+@%,".contains(&b);
    let quoted: Vec<String> = argv
        .iter()
        .map(AsRef::as_ref)
        .map(|word| {
            let plain = !word.is_empty() && word.bytes().all(safe);
            if plain { word.to_owned() } else { format!("'{}'", word.replace('\'', r"'\''")) }
        })
        .collect();
    quoted.join(" ")
}

/// The string values of every `"key": "..."` in a JSON text, at any depth.
pub fn json_strings_of(json: &str, key: &str) -> Vec<String> {
    const SPACE: [char; 4] = [' ', '\n', '\t', '\r'];
    let needle = format!("\"{key}\"");
    let mut found = Vec::new();
    let mut rest = json;
    while let Some((_, after)) = rest.split_once(&needle) {
        rest = after.trim_start_matches(SPACE);
        if let Some(value) = rest.strip_prefix(':') {
            rest = value.trim_start_matches(SPACE);
            if rest.starts_with('"') {
                found.extend(Json::parse(rest).and_then(Json::as_str));
            }
        }
    }
    found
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

impl PaneAsk {
    fn command_words(&self) -> impl Iterator<Item = &str> {
        self.command.iter().map(String::as_str)
    }
}

/// The new pane is left or right of this one.
fn sideways(direction: Direction) -> bool {
    matches!(direction, Direction::Right | Direction::Left)
}

/// The new pane comes first of the two.
fn before_this_pane(direction: Direction) -> bool {
    matches!(direction, Direction::Left | Direction::Up)
}

/// A pane's share as a whole number of percent.
fn percent(share: f64) -> String {
    js_number((share * 100.0).round())
}

/// Opens a pane beside this one that runs `command`, as cli.ts openPane does with pixel: the Rex session when --size
/// asks for a resize, detect(), the caller's tty, then the terminal's getCurrentPane and split. `size` is the new
/// pane's share, from --size.
pub fn open_pane(
    plat: &dyn Plat,
    assets: &dyn Assets,
    process: &dyn Process,
    env: EnvView,
    command: Vec<String>,
    direction: Direction,
    size: Option<f64>,
) -> Result<(), CannotSplit> {
    let env = if size.is_some() { with_rex_session(process, env) } else { env };
    let host = detect_terminal(&env).ok_or_else(|| CannotSplit::new("unrecognized terminal"))?;
    // pixel's vscode module has no split, and its ghostty module has no getCurrentPane where Ghostty cannot be
    // scripted: cli.ts then prints cannotOpenPanes.
    if host == PaneHost::Vscode || host == PaneHost::Ghostty && !script::ghostty_scriptable(&env) {
        return Err(CannotSplit::new("could not open pane (unsupported terminal)"));
    }
    let ask = PaneAsk { env, command, direction, size, tty: caller_tty(plat, process) };
    match host {
        PaneHost::Rex => split_rex(process, &ask),
        PaneHost::Tmux => split_tmux(process, &ask),
        PaneHost::Wezterm => split_wezterm(process, &ask),
        PaneHost::Kitty => cli::split_kitty(plat, process, &ask),
        PaneHost::Cmux => cli::split_cmux(process, &ask),
        PaneHost::Herdr => cli::split_herdr(process, &ask),
        PaneHost::Tty7 => cli::split_tty7(process, &ask),
        PaneHost::Supacode => cli::split_supacode(plat, process, &ask),
        PaneHost::Thurm => cli::split_thurm(plat, process, &ask),
        PaneHost::Iterm2 => script::split_iterm2(assets, process, &ask),
        PaneHost::Ghostty => script::split_ghostty(plat, assets, process, &ask),
        PaneHost::Vscode => Ok(()),
    }
}

/// cli.ts withRexSession: pixel resizes a new Rex pane only with REX_SESSION, which Rex shells do not set, so it is
/// found from the block.
fn with_rex_session(process: &dyn Process, mut env: EnvView) -> EnvView {
    if !env.set("REX_BLOCK") || env.set("REX_SESSION") {
        return env;
    }
    let inspected = run_tool(process, "rex", &["block", "inspect", env.get("REX_BLOCK"), "--json"], None);
    let sessions = inspected.map(|text| json_strings_of(&text, "session_id")).unwrap_or_default();
    if let Some(session) = sessions.into_iter().find(|id| id.starts_with("session:")) {
        env.vars.insert("REX_SESSION".to_owned(), session);
    }
    env
}

/// std.path.join for a folder and a file's name: the folder is not normalized.
fn join(dir: &str, name: &str) -> String {
    format!("{}/{name}", dir.strip_suffix('/').unwrap_or(dir))
}

fn split_rex(process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let env = &ask.env;
    let bin = if env.set("REX_BIN_DIR") { join(env.get("REX_BIN_DIR"), "rex") } else { "rex".to_owned() };
    let block = env.get("REX_BLOCK");
    let session = env.get("REX_SESSION");
    if block.is_empty() {
        return Err(CannotSplit::not_this_pane(PaneHost::Rex));
    }
    let listed = run_tool(process, &bin, &["block", "ls", "--json"], None)?;
    if !json_strings_of(&listed, "block_id").iter().any(|id| id == block) {
        return Err(CannotSplit::not_this_pane(PaneHost::Rex));
    }
    let side = match ask.direction {
        Direction::Down => "below",
        Direction::Up => "above",
        side => side.name(),
    };
    let mut args = vec!["split", "--block", block, "--split", side, "--"];
    args.extend(ask.command_words());
    let answer = run_tool(process, &bin, &args, None)?;
    let created = text::trim(&answer);
    let Some(share) = ask.size else { return Ok(()) };
    if created.is_empty() || session.is_empty() {
        return Ok(());
    }
    let axis = if sideways(ask.direction) { "horizontal" } else { "vertical" };
    let (before, after, ratio) =
        if before_this_pane(ask.direction) { (created, block, share) } else { (block, created, 1.0 - share) };
    let request = format!(
        "{{\"session_id\":{},\"direction\":\"{axis}\",\"before_block_id\":{},\"after_block_id\":{},\"ratio\":{}}}",
        jstr(session),
        jstr(before),
        jstr(after),
        jnum(ratio),
    );
    run_tool(process, &bin, &["api", "call", "session.resize_pane", &request], None)?;
    Ok(())
}

fn split_tmux(process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    // In the new pane this message would close with it, unread.
    if !graphics_unchecked(&ask.env) && tmux_passthrough_off(process, &ask.env) {
        return Err(CannotSplit::new(TMUX_MESSAGE));
    }
    let own = ask.env.get("TMUX_PANE");
    if own.is_empty() {
        return Err(CannotSplit::not_this_pane(PaneHost::Tmux));
    }
    let format = "#{session_name}\t#{window_id}\t#{pane_id}\t#{pane_title}";
    let listed = run_tool(process, "tmux", &["list-panes", "-a", "-F", format], None)?;
    if !text::lines(&listed).any(|line| line.split('\t').nth(2) == Some(own)) {
        return Err(CannotSplit::not_this_pane(PaneHost::Tmux));
    }
    let length = ask.size.map(|share| format!("{}%", percent(share)));
    let command = shell_quote(&ask.command);
    let mut args = vec!["split-window", if sideways(ask.direction) { "-h" } else { "-v" }];
    if before_this_pane(ask.direction) {
        args.push("-b");
    }
    if let Some(length) = &length {
        args.extend(["-l", length]);
    }
    args.extend(["-t", own, &command]);
    run_tool(process, "tmux", &args, None)?;
    Ok(())
}

fn split_wezterm(process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let own = ask.env.get("WEZTERM_PANE");
    if own.is_empty() {
        return Err(CannotSplit::not_this_pane(PaneHost::Wezterm));
    }
    let listed = run_tool(process, "wezterm", &["cli", "list", "--format", "json"], None)?;
    if !wezterm_panes(&listed).unwrap_or_default().iter().any(|id| id.to_string() == own) {
        return Err(CannotSplit::not_this_pane(PaneHost::Wezterm));
    }
    let side = match ask.direction {
        Direction::Right => "--right",
        Direction::Left => "--left",
        Direction::Down => "--bottom",
        Direction::Up => "--top",
    };
    let share = ask.size.map(percent);
    let mut args = vec!["cli", "split-pane", side];
    // pixel leaves the size out, so WezTerm halves the pane.
    if let Some(share) = &share {
        args.extend(["--percent", share]);
    }
    args.push("--");
    args.extend(ask.command_words());
    run_tool(process, "wezterm", &args, None)?;
    Ok(())
}

/// The pane ids of `wezterm cli list`.
fn wezterm_panes(listed: &str) -> Result<Vec<u64>, BadJson> {
    let mut ids = Vec::new();
    for pane in Json::parse(listed)?.items()? {
        if let Some(id) = pane.field("pane_id")? {
            ids.push(id.raw().parse().map_err(|_| BadJson)?);
        }
    }
    Ok(ids)
}

/// The caller asked for a preview that is not checked for images, as src/cli.ts imageProblem reads it.
pub fn graphics_unchecked(env: &EnvView) -> bool {
    env.set("PIXEL_RENDERER") || env.set("PIXEL_SKIP_GRAPHICS_CHECK")
}

/// tmux's allow-passthrough for this pane is off: no image reaches the terminal. pixel's passthroughAllowed reads
/// the same option and counts any failure to read it as allowed.
pub fn tmux_passthrough_off(process: &dyn Process, env: &EnvView) -> bool {
    if !env.set("TMUX") {
        return false;
    }
    let mut args = vec!["show-options", "-Apv"];
    if env.set("TMUX_PANE") {
        args.extend(["-t", env.get("TMUX_PANE")]);
    }
    args.push("allow-passthrough");
    run_tool(process, "tmux", &args, None).is_ok_and(|setting| text::trim(&setting) == "off")
}

/// How many terminals show a tmux pane, and when one last attached to its session, in seconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TmuxViewers {
    showing: u32,
    attached: u64,
}

impl TmuxViewers {
    pub fn is_none(self) -> bool {
        self.showing == 0
    }

    /// What tmux says for TMUX_VIEWERS. No terminal shows a pane behind a zoomed one or in a mode such as copy-mode,
    /// although its window is on the screen.
    fn read(answer: &str) -> Option<TmuxViewers> {
        let words: Vec<&str> = text::trim(answer).split(' ').collect();
        let [showing, attached, zoomed, active, modes] = words[..] else { return None };
        let covered = zoomed == "1" && active == "0" || modes != "0";
        Some(TmuxViewers { showing: if covered { 0 } else { showing.parse().ok()? }, attached: attached.parse().ok()? })
    }
}

const TMUX_VIEWERS: &str =
    "#{window_active_clients} #{session_last_attached} #{window_zoomed_flag} #{pane_active} #{pane_in_mode}";

pub fn tmux_viewers(process: &dyn Process, pane: &str) -> Option<TmuxViewers> {
    let answer = run_tool(process, "tmux", &["display-message", "-p", "-t", pane, TMUX_VIEWERS], None).ok()?;
    TmuxViewers::read(&answer)
}

/// How often a preview in a tmux pane out of sight looks whether that has changed.
const TMUX_LOOK_MS: u32 = 200;

/// Waits until the keys typed in some terminal go to this tmux pane. Before that no terminal can say whether it shows
/// images: tmux drops the question of a pane out of sight, or with `allow-passthrough all` passes it on and gives the
/// answer to the pane that has the keys. A tmux that does not say counts as on this pane.
pub fn wait_for_tmux_pane(plat: &dyn Plat, process: &dyn Process, stdio: &dyn Stdio, env: &EnvView) {
    if !env.set("TMUX") || !env.set("TMUX_PANE") {
        return;
    }
    let format = "#{window_active_clients} #{pane_active}";
    let args = ["display-message", "-p", "-t", env.get("TMUX_PANE"), format];
    let mut told = false;
    loop {
        let answer = run_tool(process, "tmux", &args, None).unwrap_or_default();
        match text::trim(&answer).split_once(' ') {
            Some(("0", _)) => {}
            Some((_, "0")) => {
                if !told {
                    stdio.print_err("terminal-markdown-render: the preview starts when you select this pane");
                }
                told = true;
            }
            _ => return,
        }
        plat.sleep_ms(TMUX_LOOK_MS);
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{Answer, QUOTED, answering, calls, env_of, in_a_terminal, run, said, split};
    use super::*;
    use Answer::{Fails, Killed, NotRun, Prints};

    #[test]
    fn a_covered_tmux_pane_has_no_viewers() {
        let none = |answer: &str| TmuxViewers::read(answer).map(TmuxViewers::is_none);
        assert_eq!(none("1 1767170000 0 0 0\n"), Some(false));
        assert_eq!(none("0 1767170000 0 1 0\n"), Some(true));
        // Behind a zoomed pane, zoomed itself, and in copy-mode.
        assert_eq!(none("1 1767170000 1 0 0\n"), Some(true));
        assert_eq!(none("1 1767170000 1 1 0\n"), Some(false));
        assert_eq!(none("1 1767170000 0 1 1\n"), Some(true));
        assert_eq!(none(""), None);
    }

    #[test]
    fn terminals_are_recognised_in_pixels_order() {
        let detect = |pairs: &[(&str, &str)]| detect_terminal(&env_of(pairs));
        assert_eq!(detect(&[]), None);
        assert_eq!(detect(&[("REX_BLOCK", "block:1")]), Some(PaneHost::Rex));
        assert_eq!(detect(&[("REX_BLOCK", "block:1"), ("TMUX", "/tmp/t,1,0")]), Some(PaneHost::Tmux));
        assert_eq!(detect(&[("REX_BLOCK", ""), ("TERM_PROGRAM", "vscode")]), Some(PaneHost::Vscode));
        assert_eq!(detect(&[("TERM", "xterm-kitty")]), Some(PaneHost::Kitty));
        assert_eq!(detect(&[("ITERM_SESSION_ID", "w0"), ("TERM_PROGRAM", "Apple_Terminal")]), None);
        assert_eq!(detect(&[("THURM_PANE_ID", "1"), ("GHOSTTY_RESOURCES_DIR", "/x")]), Some(PaneHost::Ghostty));
    }

    #[test]
    fn shell_quoting_as_pixel_does_it() {
        let quoted = shell_quote(&["/usr/bin/tmdr", "/a/b c.md", "it's", ""]);
        assert_eq!(quoted, r"/usr/bin/tmdr '/a/b c.md' 'it'\''s' ''");
    }

    #[test]
    fn string_values_of_a_key() {
        let text = "{\n  \"blocks\": [\n    {\n      \"block_id\": \"block:a\",\n      \"x\": 1\n    },\n    {\"block_id\":\"block:b\"}\n  ]\n}";
        assert_eq!(json_strings_of(text, "block_id"), ["block:a", "block:b"]);
        assert!(json_strings_of(text, "nope").is_empty());
    }

    #[test]
    fn why_a_program_failed() {
        let message = |answer| {
            let system = answering(&[answer]);
            run_tool(&system, "tool", &["a", "b c"], None).unwrap_err()
        };
        assert_eq!(message(Fails("boom\n")).message, "Command failed: tool a b c\nboom\n");
        assert_eq!(message(Fails("boom\n")).stdout, "some");
        assert!(!message(Fails("")).timed_out);
        assert_eq!(message(Killed("half")).message, "Command failed: tool a b c\nhalf");
        assert!(message(Killed("")).timed_out);
        assert_eq!(message(NotRun(ErrorKind::NotFound)).message, "spawn tool ENOENT");
        assert_eq!(message(NotRun(ErrorKind::PermissionDenied)).message, "spawn tool EACCES");
        assert_eq!(message(NotRun(ErrorKind::Other)).message, "spawn tool EIO");
        assert!(!message(NotRun(ErrorKind::Other)).timed_out);
        assert_eq!(message(NotRun(ErrorKind::TimedOut)).message, "Command failed: tool a b c\n");
        assert!(message(NotRun(ErrorKind::TimedOut)).timed_out);
    }

    #[test]
    fn the_first_terminal_up_the_process_tree() {
        let tty = |answers: &[Answer<'_>]| {
            let system = answering(answers);
            (caller_tty(&system, &system), calls(&system).len())
        };
        assert_eq!(
            tty(&[Prints(" 77 ??\n"), Prints("  5 ?\n"), Prints("1 ttys003\n")]),
            (Some("/dev/ttys003".into()), 3)
        );
        assert_eq!(tty(&[Prints("1 ??\n")]), (None, 1));
        assert_eq!(tty(&[Prints("\n")]), (None, 1));
        assert_eq!(tty(&[Prints("x ??\n")]), (None, 1));
        assert_eq!(tty(&[NotRun(ErrorKind::TimedOut)]), (None, 1));
        assert_eq!(tty(&[Prints("77 ??\n"); 30]), (None, 30));

        let system = answering(&[Prints("77 ??\n"), Prints("1 ttys003\n")]);
        caller_tty(&system, &system);
        let ps = |pid| run("ps", &["-o", "ppid=,tty=", "-p", pid]);
        assert_eq!(calls(&system), [ps("42"), ps("77")]);
    }

    #[test]
    fn numbers_and_values_as_javascript_writes_them() {
        let numbers =
            [(7.0, "7"), (-0.0, "0"), (0.33333, "0.33333"), (1e21, "1e+21"), (1.5e-7, "1.5e-7"), (f64::NAN, "NaN")];
        for (x, text) in numbers {
            assert_eq!(js_number(x), text);
        }
        let text = |json| js_text(Json::parse(json).unwrap()).unwrap();
        assert_eq!(text("7.0").as_deref(), Some("7"));
        assert_eq!(text("true").as_deref(), Some("true"));
        assert_eq!(text("null"), None);
        assert_eq!(text(r#"{"a":1}"#).as_deref(), Some("[object Object]"));
        assert_eq!(text("[1, 2]").as_deref(), Some("[1, 2]"));
        for falsy in [None, Some(""), Some("0"), Some("false"), Some("NaN")] {
            assert!(!js_truthy(falsy));
        }
        assert!(js_truthy(Some("no")));
    }

    #[test]
    fn json_parses_message_names_a_whole_character() {
        assert_eq!(json_parse_message("  oops"), "Unexpected token 'o', \"  oops\" is not valid JSON");
        assert_eq!(json_parse_message("żle"), "Unexpected token 'ż', \"żle\" is not valid JSON");
        assert_eq!(json_parse_message(" \n"), "Unexpected end of JSON input");
    }

    #[test]
    fn no_terminal_that_can_split() {
        let open = |env: &[(&str, &str)]| {
            let system = answering(&[]);
            said(open_pane(&system, &system, &system, env_of(env), vec![], Direction::Right, None))
        };
        assert_eq!(open(&[]), "unrecognized terminal");
        assert_eq!(open(&[("TERM_PROGRAM", "vscode")]), "could not open pane (unsupported terminal)");
        let old = [("TERM_PROGRAM", "ghostty"), ("TERM_PROGRAM_VERSION", "1.2.3")];
        assert_eq!(open(&old), "could not open pane (unsupported terminal)");
    }

    const REX: [(&str, &str); 3] = [("REX_BLOCK", "block:a"), ("REX_SESSION", "session:s"), ("REX_BIN_DIR", "/r/bin")];
    const REX_BLOCKS: &str = r#"{"blocks":[{"block_id":"block:b"},{"block_id":"block:a"}]}"#;

    #[test]
    fn rex() {
        let system = in_a_terminal(&[Prints(REX_BLOCKS), Prints("block:new\n")]);
        let listed = run("/r/bin/rex", &["block", "ls", "--json"]);
        let in_rex =
            |side| run("/r/bin/rex", &["split", "--block", "block:a", "--split", side, "--", "tmdr", "it's.md"]);
        assert_eq!(split(&system, &REX, Direction::Down, None), ("ok".into(), vec![listed.clone(), in_rex("below")]));

        let resized = [
            (Direction::Right, "right", "horizontal", "block:a", "block:new", "0.75"),
            (Direction::Left, "left", "horizontal", "block:new", "block:a", "0.25"),
            (Direction::Down, "below", "vertical", "block:a", "block:new", "0.75"),
            (Direction::Up, "above", "vertical", "block:new", "block:a", "0.25"),
        ];
        for (direction, side, axis, before, after, ratio) in resized {
            let system = in_a_terminal(&[Prints(REX_BLOCKS), Prints("block:new\n"), Prints("")]);
            let request = format!(
                r#"{{"session_id":"session:s","direction":"{axis}","before_block_id":"{before}","after_block_id":"{after}","ratio":{ratio}}}"#
            );
            let resize = run("/r/bin/rex", &["api", "call", "session.resize_pane", &request]);
            assert_eq!(
                split(&system, &REX, direction, Some(0.25)),
                ("ok".into(), vec![listed.clone(), in_rex(side), resize])
            );
        }
    }

    #[test]
    fn rex_that_does_not_know_this_block() {
        let not_here = "could not work out which rex pane this is";
        for listed in [r#"{"blocks":[{"block_id":"block:b"}]}"#, "", "nope"] {
            let system = in_a_terminal(&[Prints(listed)]);
            assert_eq!(split(&system, &REX, Direction::Right, None).0, not_here);
        }
        let system = in_a_terminal(&[]);
        assert_eq!(split(&system, &[("TERM_PROGRAM", "rex")], Direction::Right, None), (not_here.into(), vec![]));
        let system = in_a_terminal(&[NotRun(ErrorKind::NotFound)]);
        assert_eq!(split(&system, &REX, Direction::Right, None).0, "spawn /r/bin/rex ENOENT");
    }

    #[test]
    fn the_rex_session_is_found_from_the_block() {
        let env = [("REX_BLOCK", "block:a")];
        let session = |answer| {
            let system = answering(&[answer]);
            let found = with_rex_session(&system, env_of(&env));
            assert_eq!(calls(&system), [run("rex", &["block", "inspect", "block:a", "--json"])]);
            found.get("REX_SESSION").to_owned()
        };
        assert_eq!(session(Prints(r#"{"session_id":"x","a":{"session_id" : "session:s"}}"#)), "session:s");
        assert_eq!(session(Prints("{}")), "");
        assert_eq!(session(NotRun(ErrorKind::TimedOut)), "");

        // One that is known, or no Rex at all, is not looked up.
        let system = answering(&[]);
        assert_eq!(with_rex_session(&system, env_of(&REX)).get("REX_SESSION"), "session:s");
        assert!(!with_rex_session(&system, env_of(&[])).has("REX_SESSION"));
    }

    const TMUX: [(&str, &str); 2] = [("TMUX", "/tmp/t,1,0"), ("TMUX_PANE", "%3")];

    #[test]
    fn tmux() {
        let setting = run("tmux", &["show-options", "-Apv", "-t", "%3", "allow-passthrough"]);
        let list = run("tmux", &["list-panes", "-a", "-F", "#{session_name}\t#{window_id}\t#{pane_id}\t#{pane_title}"]);
        let flags: [(_, _, &[&str]); 5] = [
            (Direction::Right, None, &["-h"]),
            (Direction::Left, None, &["-h", "-b"]),
            (Direction::Down, None, &["-v"]),
            (Direction::Up, None, &["-v", "-b"]),
            (Direction::Up, Some(0.333), &["-v", "-b", "-l", "33%"]),
        ];
        for (direction, size, flags) in flags {
            let system = in_a_terminal(&[Prints("on\n"), Prints("s\t@1\t%1\tx\r\ns\t@1\t%3\ta\tb\n"), Prints("")]);
            let opened = run("tmux", &[&["split-window"], flags, &["-t", "%3", QUOTED]].concat());
            assert_eq!(
                split(&system, &TMUX, direction, size),
                ("ok".into(), vec![setting.clone(), list.clone(), opened])
            );
        }

        let not_here = "could not work out which tmux pane this is";
        let system = in_a_terminal(&[Prints("on\n"), Prints("s\t@1\t%33\tx\n\n%3\n")]);
        assert_eq!(split(&system, &TMUX, Direction::Right, None).0, not_here);
        assert_eq!(split(&in_a_terminal(&[Prints("on\n")]), &TMUX[..1], Direction::Right, None).0, not_here);
    }

    #[test]
    fn tmux_that_passes_no_images_through_gets_no_pane() {
        let system = in_a_terminal(&[Prints("off\n")]);
        assert_eq!(split(&system, &TMUX, Direction::Right, None).0, TMUX_MESSAGE);
        // A preview that needs none is not held up.
        for unchecked in ["PIXEL_RENDERER", "PIXEL_SKIP_GRAPHICS_CHECK"] {
            let system = in_a_terminal(&[Prints("s\t@1\t%3\tx\n"), Prints("")]);
            let env = [&TMUX[..], &[(unchecked, "1")]].concat();
            assert_eq!(split(&system, &env, Direction::Right, None).0, "ok");
        }
    }

    #[test]
    fn wezterm() {
        let env = [("WEZTERM_PANE", "7")];
        let list = run("wezterm", &["cli", "list", "--format", "json"]);
        let flags = [
            (Direction::Right, "--right"),
            (Direction::Left, "--left"),
            (Direction::Down, "--bottom"),
            (Direction::Up, "--top"),
        ];
        for (direction, flag) in flags {
            let system = in_a_terminal(&[Prints(r#"[{"pane_id":1},{},{"pane_id":7}]"#), Prints("8\n")]);
            let opened = run("wezterm", &["cli", "split-pane", flag, "--percent", "30", "--", "tmdr", "it's.md"]);
            assert_eq!(split(&system, &env, direction, Some(0.3)), ("ok".into(), vec![list.clone(), opened]));
        }
        let system = in_a_terminal(&[Prints(r#"[{"pane_id":7}]"#), Prints("8\n")]);
        let opened = run("wezterm", &["cli", "split-pane", "--right", "--", "tmdr", "it's.md"]);
        assert_eq!(split(&system, &env, Direction::Right, None), ("ok".into(), vec![list, opened]));

        for listed in ["[]", "", "{}", r#"[{"pane_id":7},{"pane_id":"8"}]"#, r#"[{"pane_id":7},5]"#] {
            let system = in_a_terminal(&[Prints(listed)]);
            let message = split(&system, &env, Direction::Right, None).0;
            assert_eq!(message, "could not work out which wezterm pane this is", "{listed}");
        }
    }

    #[test]
    fn whether_tmux_passes_images_through() {
        let off = |answer, env: &[(&str, &str)]| tmux_passthrough_off(&answering(&[answer]), &env_of(env));
        assert!(off(Prints("off\n"), &TMUX));
        assert!(!off(Prints("on\n"), &TMUX));
        assert!(!off(NotRun(ErrorKind::TimedOut), &TMUX));
        assert!(!off(Prints("off\n"), &[]));

        let system = answering(&[Prints(""), Prints("")]);
        tmux_passthrough_off(&system, &env_of(&TMUX));
        tmux_passthrough_off(&system, &env_of(&TMUX[..1]));
        assert_eq!(
            calls(&system),
            [
                run("tmux", &["show-options", "-Apv", "-t", "%3", "allow-passthrough"]),
                run("tmux", &["show-options", "-Apv", "allow-passthrough"]),
            ]
        );
    }

    #[test]
    fn a_preview_in_tmux_waits_until_its_pane_has_the_keys() {
        let look = run("tmux", &["display-message", "-p", "-t", "%3", "#{window_active_clients} #{pane_active}"]);
        let sleep = "sleep_ms 200".to_owned();
        let waits = |answers: &[Answer<'_>], env: &[(&str, &str)]| {
            let system = answering(answers);
            wait_for_tmux_pane(&system, &system, &system, &env_of(env));
            calls(&system)
        };
        assert_eq!(waits(&[Prints("1 1\n")], &TMUX), std::slice::from_ref(&look));
        let hidden = waits(&[Prints("0 1\n"), Prints("0 0\n"), Prints("2 1\n")], &TMUX);
        assert_eq!(hidden, [&look, &sleep, &look, &sleep, &look].map(String::clone));
        let beside = waits(&[Prints("1 0\n"), Prints("1 0\n"), Prints("1 1\n")], &TMUX);
        assert_eq!(beside.iter().filter(|call| call.contains("when you select this pane")).count(), 1);
        // A tmux before 3.1 does not know the first name.
        for unsaid in [Prints(" 1\n"), Prints(""), Fails("no server"), NotRun(ErrorKind::NotFound)] {
            assert_eq!(waits(&[unsaid], &TMUX), std::slice::from_ref(&look), "{unsaid:?}");
        }
        assert_eq!(waits(&[], &[]), [""; 0]);
    }
}
