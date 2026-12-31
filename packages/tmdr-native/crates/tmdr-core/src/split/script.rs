//! Splits in the terminals that are driven through osascript: iTerm2 (AppleScript) and Ghostty 1.3 and newer
//! (JavaScript for Automation). The scripts are pixel's own, copied out of its modules at build time
//! (scripts/build-native.mjs), so the text osascript reads is the same; this file does what pixel's iterm2.js and
//! ghostty.js do around them.

use std::cmp::Ordering;
use std::collections::HashMap;

use super::{CannotSplit, EnvView, PaneAsk, PaneHost, js_number, run_tool, shell_quote, sideways};
use crate::cli::Direction;
use crate::hostfs::fs_realpath;
use crate::sys::{Asset, Assets, Fd, Plat, Process};
use crate::text;

/// pixel's appleScript(): `osascript [flags] - <args>` with the script on stdin, its answer trimmed, and its failures
/// worded for the app.
fn osascript(
    process: &dyn Process,
    app: &str,
    flags: &[&str],
    script: &str,
    args: &[&str],
) -> Result<String, CannotSplit> {
    let full = [flags, &["-"], args].concat();
    match run_tool(process, "osascript", &full, Some(script)) {
        Ok(answer) => Ok(text::trim(&answer).to_owned()),
        Err(failed) if failed.timed_out => Err(CannotSplit::new(format!(
            "controlling {app} timed out — this environment may lack macOS automation permission for {app}"
        ))),
        Err(failed) => match text::trim(&failed.stderr) {
            "" => Err(failed.into()),
            stderr => Err(CannotSplit::new(format!("controlling {app} failed: {stderr}"))),
        },
    }
}

// ---------------------------------------------------------------------------------------------------- iTerm2

pub(super) fn split_iterm2(assets: &dyn Assets, process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let exported = ask.env.get("ITERM_SESSION_ID").split(':').nth(1).unwrap_or("");
    let listed = osascript(process, "iTerm2", &[], assets.text(Asset::ItermList), &[])?;
    // The id and the tty of each session.
    let sessions: Vec<(&str, Option<&str>)> = listed
        .split('\n')
        .filter(|line| !text::trim(line).is_empty())
        .filter_map(|line| {
            let mut fields = line.split('\t').skip(2);
            Some((fields.next()?, fields.next()))
        })
        .collect();
    // getCurrentPane: the session on this tty, else the one the shell was started in (which may be gone).
    let on_this_tty = |tty: &str| sessions.iter().find(|(_, owned)| *owned == Some(tty));
    let mine = ask.tty.as_deref().and_then(on_this_tty).or_else(|| sessions.iter().find(|(id, _)| *id == exported));
    let Some((session, _)) = mine else {
        return Err(CannotSplit::not_this_pane(PaneHost::Iterm2));
    };
    let place = match ask.direction {
        Direction::Right => "beside",
        Direction::Down => "below",
        Direction::Left | Direction::Up => return Err(CannotSplit::new("iTerm2 only splits right and down")),
    };
    let command = shell_quote(&ask.command);
    let answer = osascript(process, "iTerm2", &[], assets.text(Asset::ItermSplit), &[session, &command, place])?;
    if answer == "ok" { Ok(()) } else { Err(pane_went_away()) }
}

fn pane_went_away() -> CannotSplit {
    CannotSplit::new("this pane went away before we could split it")
}

// ---------------------------------------------------------------------------------------------------- Ghostty

/// String.prototype.localeCompare(other, undefined, { numeric: true }) for version strings: runs of digits compare
/// as numbers, other characters with punctuation before digits before letters, letters without case.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.as_bytes(), b.as_bytes());
    while let (Some(first_a), Some(first_b)) = (a.first(), b.first()) {
        let order = if first_a.is_ascii_digit() && first_b.is_ascii_digit() {
            let (number_a, number_b);
            (number_a, a) = leading_number(a);
            (number_b, b) = leading_number(b);
            number_a.len().cmp(&number_b.len()).then_with(|| number_a.cmp(number_b))
        } else {
            (a, b) = (&a[1..], &b[1..]);
            char_rank(*first_a).cmp(&char_rank(*first_b))
        };
        if order.is_ne() {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

/// The digits at the start of `s` without leading zeros, but at least one, and what follows them.
fn leading_number(s: &[u8]) -> (&[u8], &[u8]) {
    let end = s.iter().position(|b| !b.is_ascii_digit()).unwrap_or(s.len());
    let (digits, rest) = s.split_at(end);
    let zeros = digits.iter().take_while(|b| **b == b'0').count().min(digits.len() - 1);
    (&digits[zeros..], rest)
}

/// A character's place in the root collation: punctuation, then digits, then letters (case folded).
fn char_rank(c: u8) -> u32 {
    let base = match c {
        b'A'..=b'Z' | b'a'..=b'z' => 1000,
        b'0'..=b'9' => 500,
        _ => 0,
    };
    base + u32::from(c.to_ascii_lowercase())
}

/// pixel's ghostty module can script Ghostty only on macOS, from 1.3.0, which it reads from TERM_PROGRAM_VERSION.
pub fn ghostty_scriptable(env: &EnvView) -> bool {
    let version = "TERM_PROGRAM_VERSION";
    cfg!(target_os = "macos") && (!env.has(version) || compare_versions(env.get(version), "1.3.0").is_ge())
}

/// pixel's DIRECTION_CODES: the Apple event enum for each split direction.
fn ghostty_direction(direction: Direction) -> &'static str {
    match direction {
        Direction::Right => "GSrt",
        Direction::Left => "GSlf",
        Direction::Down => "GSdn",
        Direction::Up => "GSup",
    }
}

/// JavaScript's `\s` within ASCII, so with the vertical tab.
fn is_space(c: char) -> bool {
    c.is_ascii_whitespace() || c == '\u{b}'
}

/// pixel's GHOSTTY_BINARY: `.app/Contents/MacOS/ghostty` followed by a space or the end.
pub fn is_ghostty_command(command: &str) -> bool {
    command.split(".app/Contents/MacOS/ghostty").skip(1).any(|after| after.is_empty() || after.starts_with(is_space))
}

/// Splits a line into its leading whitespace-separated words and the rest, as `^(\d+)\s+(\d+)\s+(.*)$` and
/// `^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$` read a ps line: `WORDS` words, of which the first two must be digits, then the
/// rest. None when the line does not match.
fn ps_fields<const WORDS: usize>(line: &str) -> Option<([&str; WORDS], &str)> {
    let mut words = [""; WORDS];
    let mut rest = line;
    for (k, word) in words.iter_mut().enumerate() {
        let (found, after) = rest.split_at(rest.find(is_space)?);
        if found.is_empty() || k < 2 && !found.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *word = found;
        rest = after.trim_start_matches(is_space);
    }
    Some((words, rest))
}

/// pixel's ghosttyAncestor: walks up from this process with ps until a Ghostty binary.
fn ghostty_ancestor(plat: &dyn Plat, process: &dyn Process) -> Option<i64> {
    let mut pid = i64::from(plat.pid());
    for _hop in 0..64 {
        if pid <= 1 {
            break;
        }
        let listed = run_tool(process, "ps", &["-o", "pid=,ppid=,command=", "-p", &pid.to_string()], None).ok()?;
        let ([_, parent], command) = ps_fields(text::trim(&listed))?;
        if is_ghostty_command(command) {
            return Some(pid);
        }
        pid = parent.parse().unwrap_or(0);
    }
    None
}

struct PsRow {
    pid: i64,
    parent: i64,
    tty: String,
    command: String,
}

/// pixel's ghosttyAbove over a ps listing.
fn ghostty_above(start: i64, rows: &[PsRow]) -> Option<i64> {
    let mut pid = start;
    for _hop in 0..64 {
        let row = rows.iter().find(|row| row.pid == pid)?;
        if is_ghostty_command(&row.command) {
            return Some(pid);
        }
        pid = row.parent;
    }
    None
}

/// Every process, from ps.
fn ps_rows(process: &dyn Process) -> Result<Vec<PsRow>, CannotSplit> {
    let listed = run_tool(process, "ps", &["-axo", "pid=,ppid=,tty=,command="], None)?;
    let mut rows: Vec<PsRow> = Vec::new();
    for line in listed.split('\n') {
        let Some(([pid, parent, tty], command)) = ps_fields(text::trim(line)) else { continue };
        let row = PsRow {
            pid: pid.parse().unwrap_or(0),
            parent: parent.parse().unwrap_or(0),
            tty: tty.to_owned(),
            command: command.to_owned(),
        };
        // A Map keyed by pid: a later row with the same pid replaces the earlier one in place.
        match rows.iter_mut().find(|earlier| earlier.pid == row.pid) {
            Some(earlier) => *earlier = row,
            None => rows.push(row),
        }
    }
    Ok(rows)
}

/// pixel's findOwner: the Ghostty process to send Apple events to.
fn ghostty_owner(plat: &dyn Plat, process: &dyn Process, tty: &str) -> Result<i64, CannotSplit> {
    if let Some(pid) = ghostty_ancestor(plat, process) {
        return Ok(pid);
    }
    let rows = ps_rows(process)?;
    let on_this_tty = rows.iter().filter(|row| format!("/dev/{}", row.tty) == tty).map(|row| row.pid);
    let mut starts = std::iter::once(i64::from(plat.pid())).chain(on_this_tty);
    if let Some(pid) = starts.find_map(|start| ghostty_above(start, &rows)) {
        return Ok(pid);
    }
    let running: Vec<i64> = rows.iter().filter(|row| is_ghostty_command(&row.command)).map(|row| row.pid).collect();
    match running[..] {
        [pid] => Ok(pid),
        [] => Err(CannotSplit::new("Ghostty is not running, so there is no window to script")),
        _ => {
            let pids: Vec<String> = running.iter().map(i64::to_string).collect();
            Err(CannotSplit::new(format!(
                "{} Ghostty processes are running (pids {}) and this shell is not inside any of them, so we cannot tell which one to script",
                running.len(),
                pids.join(", ")
            )))
        }
    }
}

/// One pane of the Ghostty script's `list`.
#[derive(Clone)]
struct GhosttyPane {
    id: String,
    tty: Option<String>,
    dir: String,
}

/// The Ghostty process, found once, and what its script does, as pixel's ghosttyCommand keeps them.
struct Ghostty<'a> {
    plat: &'a dyn Plat,
    assets: &'a dyn Assets,
    process: &'a dyn Process,
    owner: String,
}

impl Ghostty<'_> {
    fn command(&self, command: &str, args: &[&str]) -> Result<String, CannotSplit> {
        let full = [&[self.owner.as_str(), command], args].concat();
        osascript(self.process, "Ghostty", &["-l", "JavaScript"], self.assets.text(Asset::GhosttyScript), &full)
    }

    /// pixel's listPanes(tty): the script's list, with ttys from ps for panes that report only a process.
    fn list(&self) -> Result<Vec<GhosttyPane>, CannotSplit> {
        let listed = self.command("list", &[])?;
        let rows: Vec<ListRow<'_>> = listed.split('\n').filter_map(ListRow::parse).collect();
        let pids: Vec<&str> = rows.iter().filter_map(ListRow::pid_without_tty).collect();
        let tty_of = if pids.is_empty() { HashMap::new() } else { self.ttys(&pids) };
        let panes = rows.iter().map(|row| GhosttyPane {
            id: row.id.to_owned(),
            tty: match row.pid_without_tty() {
                Some(pid) => tty_of.get(pid).cloned(),
                None => (!row.tty.is_empty()).then(|| row.tty.to_owned()),
            },
            dir: row.dir.to_owned(),
        });
        Ok(panes.collect())
    }

    /// The terminals of processes, from ps.
    fn ttys(&self, pids: &[&str]) -> HashMap<String, String> {
        let listing =
            run_tool(self.process, "ps", &["-o", "pid=,tty=", "-p", &pids.join(",")], None).unwrap_or_default();
        let ttys = listing.split('\n').filter_map(|line| {
            let mut words = text::words(line);
            let (pid, tty) = (words.next()?, words.next()?);
            (tty != "??").then(|| (pid.to_owned(), format!("/dev/{tty}")))
        });
        ttys.collect()
    }
}

/// A line of the Ghostty script's `list`: window, tab, pane, foreground process, tty and directory. A field that is
/// not there is empty, where JavaScript's destructuring gives undefined, which pixel treats as empty.
struct ListRow<'a> {
    id: &'a str,
    pid: &'a str,
    tty: &'a str,
    dir: &'a str,
}

impl<'a> ListRow<'a> {
    fn parse(line: &'a str) -> Option<ListRow<'a>> {
        if text::trim(line).is_empty() {
            return None;
        }
        // The directory is all of the rest: it may have tabs in it.
        let mut fields = line.splitn(6, '\t').skip(2);
        let mut field = || fields.next().unwrap_or("");
        Some(ListRow { id: field(), pid: field(), tty: field(), dir: field() })
    }

    fn pid_without_tty(&self) -> Option<&'a str> {
        (!self.pid.is_empty() && self.tty.is_empty()).then_some(self.pid)
    }
}

/// os.tmpdir().
fn temp_dir(env: &EnvView) -> &str {
    let dir = ["TMPDIR", "TMP", "TEMP"].into_iter().map(|name| env.get(name)).find(|dir| !dir.is_empty());
    let dir = dir.unwrap_or("/tmp");
    dir.strip_suffix('/').filter(|parent| !parent.is_empty()).unwrap_or(dir)
}

/// encodeURIComponent.
pub fn uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// pixel's setPaneWorkingDirectory: OSC 7 with this host and the directory, written to the pane's tty.
fn set_pane_directory(plat: &dyn Plat, tty: &str, directory: &str) -> bool {
    let parts: Vec<String> = directory.split('/').map(uri_component).collect();
    let host = plat.hostname().unwrap_or_default();
    plat.write_path(tty, format!("\x1b]7;file://{host}{}\x07", parts.join("/")).as_bytes()).is_ok()
}

/// pixel's markerDirectory: a fresh directory whose path names this pane.
fn marker_directory(plat: &dyn Plat, env: &EnvView) -> String {
    let prefix = format!("{}/pixel-pane-{}-", temp_dir(env), plat.pid());
    plat.mkdtemp(&prefix).unwrap_or_else(|_| format!("{prefix}{}", plat.pid() * 7919 % 1_000_000_000))
}

/// The pane that reports the directory `marker`, looked for twice.
fn marked_pane<'a>(
    ghostty: &Ghostty<'_>,
    before: &'a [GhosttyPane],
    marker: &str,
) -> Result<Option<&'a GhosttyPane>, CannotSplit> {
    for attempt in 0..2 {
        if attempt > 0 {
            ghostty.plat.sleep_ms(120);
        }
        let listed = ghostty.command("list", &[])?;
        let mut marked = listed.split('\n').rev().filter_map(ListRow::parse).filter(|row| row.dir == marker);
        if let Some(pane) = marked.find_map(|row| before.iter().find(|pane| pane.id == row.id)) {
            return Ok(Some(pane));
        }
    }
    Ok(None)
}

/// pixel's getCurrentPane for Ghostty: the pane that reports this tty; else mark the tty with a directory through
/// OSC 7 and look for the pane that reports that directory.
fn ghostty_current(ghostty: &Ghostty<'_>, env: &EnvView, tty: &str, cwd: &str) -> Result<GhosttyPane, CannotSplit> {
    let plat = ghostty.plat;
    let before = ghostty.list()?;
    if let Some(pane) = before.iter().find(|pane| pane.tty.as_deref() == Some(tty)) {
        return Ok(pane.clone());
    }
    // mapTtys([tty], before, () => cwd)
    let marker = marker_directory(plat, env);
    let mut mapped = Ok(None);
    if set_pane_directory(plat, tty, &marker) {
        mapped = marked_pane(ghostty, &before, &marker);
        let own = mapped.as_ref().ok().copied().flatten();
        set_pane_directory(plat, tty, own.map_or(cwd, |pane| &pane.dir));
    }
    let _ = plat.rmdir(&marker);
    mapped?.cloned().ok_or_else(|| {
        CannotSplit::new(format!(
            "could not find this pane in Ghostty — we marked {tty} and no Ghostty pane reported it back, so {tty} is not a Ghostty pane (a shell inside tmux or a remote session looks like this)"
        ))
    })
}

/// pixel's panePixels: the pane's size in pixels from `CSI 14 t`, when stdin and stdout are a terminal.
fn pane_pixels(plat: &dyn Plat) -> Option<(f64, f64)> {
    if !plat.isatty(Fd::STDIN) || !plat.isatty(Fd::STDOUT) {
        return None;
    }
    let reply = plat.tty_ask(Fd::STDIN, Fd::STDOUT, "\x1b[14t", b't', 500).ok()?;
    let reply = String::from_utf8_lossy(&reply);
    let (_, rest) = reply.split_once("\x1b[4;")?;
    let (size, _) = rest.split_once('t')?;
    let (height, width) = size.split_once(';')?;
    let height: u64 = height.parse().ok()?;
    let width: u64 = width.parse().ok()?;
    Some((width as f64, height as f64))
}

/// pixel's sizeSplit: Ghostty opens splits at half, so the new pane is grown or shrunk by the difference, in points.
fn ghostty_size(ghostty: &Ghostty<'_>, pane: &str, direction: Direction, size: f64) -> Result<(), CannotSplit> {
    let Some((width, height)) = pane_pixels(ghostty.plat) else { return Ok(()) };
    let whole = if sideways(direction) { width } else { height };
    let ask_scale = "ObjC.import('AppKit'); $.NSScreen.mainScreen.backingScaleFactor";
    let read = run_tool(ghostty.process, "osascript", &["-l", "JavaScript", "-e", ask_scale], None);
    let found: f64 = read.ok().and_then(|text| text::trim(&text).parse().ok()).unwrap_or(0.0);
    let scale = if found.is_finite() && found > 0.0 { found } else { 2.0 };
    let points = (size - 0.5) * whole / scale;
    let amount = points.abs().round();
    if amount < 3.0 {
        return Ok(());
    }
    let away = match direction {
        Direction::Right => Direction::Left,
        Direction::Left => Direction::Right,
        Direction::Down => Direction::Up,
        Direction::Up => Direction::Down,
    };
    let grow = if points >= 0.0 { away } else { direction };
    ghostty.command("action", &[pane, &format!("resize_split:{},{}", grow.name(), js_number(amount))])?;
    Ok(())
}

pub(super) fn split_ghostty(
    plat: &dyn Plat,
    assets: &dyn Assets,
    process: &dyn Process,
    ask: &PaneAsk,
) -> Result<(), CannotSplit> {
    let Some(tty) = ask.tty.as_deref() else {
        return Err(CannotSplit::not_this_pane(PaneHost::Ghostty));
    };
    let cwd = fs_realpath(plat, ".").unwrap_or_else(|_| "/".to_owned());
    let owner = ghostty_owner(plat, process, tty)?.to_string();
    let ghostty = Ghostty { plat, assets, process, owner };
    let from = ghostty_current(&ghostty, &ask.env, tty, &cwd)?;
    // Ghostty execs the command from login, and Electron logs a code-signing error when its parent is login; pixel
    // keeps a shell in between, and so does this.
    let wrapped = shell_quote(&["/bin/sh", "-c", &format!("{}; exit $?", shell_quote(&ask.command))]);
    let opened = ghostty.command("split", &[&from.id, ghostty_direction(ask.direction), &from.dir, &wrapped])?;
    if opened.is_empty() || opened == "not-found" {
        return Err(pane_went_away());
    }
    if let Some(share) = ask.size {
        ghostty_size(&ghostty, &opened, ask.direction, share)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::ErrorKind;

    use super::super::fake::{Answer, QUOTED, answering, calls, env_of, in_a_terminal, run, run_with_input, split};
    use super::*;
    use Answer::{Fails, Killed, NotRun, Prints};

    #[test]
    fn version_strings_compare_as_localecompare_with_numeric_does() {
        assert_eq!(compare_versions("1.2.3", "1.3.0"), Ordering::Less);
        assert_eq!(compare_versions("1.10.0", "1.3.0"), Ordering::Greater);
        assert_eq!(compare_versions("1.3.0", "1.3.0"), Ordering::Equal);
        assert_eq!(compare_versions("1.3.0-dev", "1.3.0"), Ordering::Greater);
        assert_eq!(compare_versions("1.3", "1.3.0"), Ordering::Less);
        assert_eq!(compare_versions("", "1.3.0"), Ordering::Less);
        assert_eq!(compare_versions("01.03.00", "1.3.0"), Ordering::Equal);
        assert_eq!(compare_versions("1.b", "1.A"), Ordering::Greater);
    }

    #[test]
    fn the_ghostty_binary_in_a_ps_command() {
        assert!(is_ghostty_command("/Applications/Ghostty.app/Contents/MacOS/ghostty"));
        assert!(is_ghostty_command("/Applications/Ghostty.app/Contents/MacOS/ghostty --x"));
        assert!(!is_ghostty_command("/Applications/Ghostty.app/Contents/MacOS/ghostty-helper"));
    }

    #[test]
    fn ps_lines() {
        assert_eq!(ps_fields("12 1 /bin/zsh -l"), Some((["12", "1"], "/bin/zsh -l")));
        assert_eq!(ps_fields::<2>("12 x /bin/zsh"), None);
        assert_eq!(ps_fields::<2>("12 1"), None);
        assert_eq!(ps_fields("12 1 ttys003 /bin/zsh"), Some((["12", "1", "ttys003"], "/bin/zsh")));
    }

    #[test]
    fn encode_uri_component() {
        assert_eq!(uri_component("a b/c~(x)'"), "a%20b%2Fc~(x)'");
        assert_eq!(uri_component("é"), "%C3%A9");
    }

    #[test]
    fn the_folder_for_temporary_files() {
        assert_eq!(temp_dir(&env_of(&[])), "/tmp");
        assert_eq!(temp_dir(&env_of(&[("TMPDIR", ""), ("TMP", "/"), ("TEMP", "/x")])), "/");
        assert_eq!(temp_dir(&env_of(&[("TMPDIR", "/var/t/")])), "/var/t");
    }

    #[test]
    fn which_ghostty_can_be_scripted() {
        let scriptable = |env: &[(&str, &str)]| ghostty_scriptable(&env_of(env));
        assert_eq!(scriptable(&[]), cfg!(target_os = "macos"));
        assert_eq!(scriptable(&[("TERM_PROGRAM_VERSION", "1.3.0")]), cfg!(target_os = "macos"));
        assert!(!scriptable(&[("TERM_PROGRAM_VERSION", "1.2.9")]));
        assert!(!scriptable(&[("TERM_PROGRAM_VERSION", "")]));
    }

    // ---- iTerm2

    const ITERM: [(&str, &str); 1] = [("ITERM_SESSION_ID", "w0t0p0:S-1")];

    fn iterm_split(session: &str, place: &str) -> String {
        run_with_input("osascript", &["-", session, QUOTED, place], "the iterm split")
    }

    #[test]
    fn iterm2() {
        let list = run_with_input("osascript", &["-"], "the iterm list");
        let sessions = [
            // The session on this terminal wins over the one the shell was started in.
            ("1\t1\tS-1\t/dev/ttys009\n1\t2\tS-2\t/dev/ttys003\n", Direction::Right, "S-2", "beside"),
            ("1\t1\tS-0\t/dev/ttys001\n1\t2\tS-1\n", Direction::Down, "S-1", "below"),
        ];
        for (listed, direction, session, place) in sessions {
            let system = in_a_terminal(&[Prints(listed), Prints("ok\n")]);
            assert_eq!(
                split(&system, &ITERM, direction, Some(0.3)),
                ("ok".into(), vec![list.clone(), iterm_split(session, place)])
            );
        }
    }

    #[test]
    fn why_iterm2_opens_no_pane() {
        let message = |direction, answers: &[Answer<'_>]| split(&in_a_terminal(answers), &ITERM, direction, None).0;
        let here = Prints("1\t1\tS-1\t/dev/ttys003\n");
        assert_eq!(message(Direction::Right, &[Prints("a\tb\n")]), "could not work out which iterm2 pane this is");
        assert_eq!(message(Direction::Left, &[here]), "iTerm2 only splits right and down");
        assert_eq!(message(Direction::Up, &[here]), "iTerm2 only splits right and down");
        assert_eq!(
            message(Direction::Right, &[here, Prints("gone\n")]),
            "this pane went away before we could split it"
        );
        assert_eq!(
            message(Direction::Right, &[NotRun(ErrorKind::TimedOut)]),
            "controlling iTerm2 timed out — this environment may lack macOS automation permission for iTerm2"
        );
        assert_eq!(message(Direction::Right, &[Fails(" no (-1743)\n")]), "controlling iTerm2 failed: no (-1743)");
        assert_eq!(message(Direction::Right, &[Fails(" \n")]), "Command failed: osascript -\n \n");
        assert_eq!(message(Direction::Right, &[NotRun(ErrorKind::NotFound)]), "spawn osascript ENOENT");
    }

    // ---- Ghostty

    const GHOSTTY: [(&str, &str); 3] =
        [("TERM_PROGRAM", "ghostty"), ("TERM_PROGRAM_VERSION", "1.3.0"), ("TMPDIR", "/var/t/")];
    /// Ghostty is the parent of this process.
    const PARENT: [Answer<'static>; 2] =
        [Prints(" 42 500 tmdr x\n"), Prints(" 500 1 /Applications/Ghostty.app/Contents/MacOS/ghostty\n")];
    const HERE: Answer<'static> = Prints("w1\tt1\tP1\t\t/dev/ttys001\t/a\nw1\tt1\tP2\t\t/dev/ttys003\t/home/\té\n");
    const GONE: &str = "could not find this pane in Ghostty — we marked /dev/ttys003 and no Ghostty pane reported it back, so /dev/ttys003 is not a Ghostty pane (a shell inside tmux or a remote session looks like this)";

    fn ancestor(pid: &str) -> String {
        run("ps", &["-o", "pid=,ppid=,command=", "-p", pid])
    }

    fn script(args: &[&str]) -> String {
        run_with_input("osascript", &[&["-l", "JavaScript", "-", "500"], args].concat(), "the ghostty script")
    }

    fn split_calls(code: &str, pane: &str, dir: &str) -> Vec<String> {
        let wrapped = r"/bin/sh -c 'tmdr '\''it'\''\'\'''\''s.md'\''; exit $?'";
        vec![ancestor("42"), ancestor("500"), script(&["list"]), script(&["split", pane, code, dir, wrapped])]
    }

    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "Ghostty can be scripted on macOS only")]
    fn ghostty() {
        let codes =
            [(Direction::Right, "GSrt"), (Direction::Left, "GSlf"), (Direction::Down, "GSdn"), (Direction::Up, "GSup")];
        for (direction, code) in codes {
            let system = in_a_terminal(&[&PARENT[..], &[HERE, Prints("P3\n")]].concat());
            assert_eq!(split(&system, &GHOSTTY, direction, None), ("ok".into(), split_calls(code, "P2", "/home/\té")));
        }
        for opened in ["", "not-found\n"] {
            let system = in_a_terminal(&[&PARENT[..], &[HERE, Prints(opened)]].concat());
            let message = split(&system, &GHOSTTY, Direction::Right, None).0;
            assert_eq!(message, "this pane went away before we could split it");
        }
    }

    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "Ghostty can be scripted on macOS only")]
    fn ghostty_resizes_the_new_pane() {
        // 1600 by 900 pixels; the difference to a half, in points, goes to or comes from the new pane.
        let resized = [
            (Direction::Right, 0.75, "2\n", Some("resize_split:left,200")),
            (Direction::Left, 0.75, "1\n", Some("resize_split:right,400")),
            (Direction::Down, 0.25, "2\n", Some("resize_split:down,113")),
            (Direction::Up, 0.75, "nonsense", Some("resize_split:down,113")),
            (Direction::Right, 0.503, "2", None),
        ];
        let scale = ["-l", "JavaScript", "-e", "ObjC.import('AppKit'); $.NSScreen.mainScreen.backingScaleFactor"];
        for (direction, size, factor, action) in resized {
            let mut answers = [&PARENT[..], &[HERE, Prints("P3\n"), Prints(factor)]].concat();
            answers.extend(action.map(|_| Prints("true\n")));
            let mut system = in_a_terminal(&answers);
            system.terminal_reply = Some("\x1b[4;900;1600t");
            let mut calls = split_calls(ghostty_direction(direction), "P2", "/home/\té");
            calls.extend(["tty_ask 0 1 \x1b[14t t 500".into(), run("osascript", &scale)]);
            calls.extend(action.map(|action| script(&["action", "P3", action])));
            assert_eq!(split(&system, &GHOSTTY, direction, Some(size)), ("ok".into(), calls));
        }
        for reply in [None, Some("\x1b[4;900t"), Some("\x1b[4;900;1600"), Some("\x1b[4;1;2;3t")] {
            let answers = [&PARENT[..], &[HERE, Prints("P3\n")]].concat();
            let mut system = in_a_terminal(&answers);
            system.terminal_reply = reply;
            assert_eq!(split(&system, &GHOSTTY, Direction::Right, Some(0.75)).0, "ok");
        }
    }

    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "Ghostty can be scripted on macOS only")]
    fn ghostty_panes_that_report_only_a_process() {
        let listed = Prints("w1\tt1\tP1\t70\t\t/a\nw1\tt1\tP2\t71\t\t/b\n");
        let system = in_a_terminal(&[&PARENT[..], &[listed, Prints(" 70 ??\n 71 ttys003\n"), Prints("P3")]].concat());
        let mut calls = split_calls("GSrt", "P2", "/b");
        calls.insert(3, run("ps", &["-o", "pid=,tty=", "-p", "70,71"]));
        assert_eq!(split(&system, &GHOSTTY, Direction::Right, None), ("ok".into(), calls));
    }

    fn mark(directory: &str) -> String {
        format!("write_path /dev/ttys003 \x1b]7;file://host.local{directory}\x07")
    }

    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "Ghostty can be scripted on macOS only")]
    fn a_ghostty_pane_that_is_found_by_its_mark() {
        let before = Prints("w1\tt1\tP1\t\t\t/a\nw1\tt1\tP2\t\t\t/b c\n");
        let marker = "/var/t/pixel-pane-42-abc123";
        let marked = format!("w1\tt1\tP1\t\t\t/a\nw1\tt1\tP2\t\t\t{marker}\n");
        // The first look comes too early.
        let answers = [&PARENT[..], &[before, before, Prints(&marked), Prints("P3")]].concat();
        let system = in_a_terminal(&answers);
        let mut calls = split_calls("GSrt", "P2", "/b c");
        let looked = [
            "mkdtemp /var/t/pixel-pane-42-".into(),
            mark(marker),
            script(&["list"]),
            "sleep_ms 120".into(),
            script(&["list"]),
            mark("/b%20c"),
            format!("rmdir {marker}"),
        ];
        calls.splice(3..3, looked);
        assert_eq!(split(&system, &GHOSTTY, Direction::Right, None), ("ok".into(), calls));
    }

    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "Ghostty can be scripted on macOS only")]
    fn a_ghostty_pane_that_is_not_found() {
        let other = Prints("w1\tt1\tP1\t\t\t/a\n");
        let system = in_a_terminal(&[&PARENT[..], &[other, other, other]].concat());
        let (message, calls) = split(&system, &GHOSTTY, Direction::Right, None);
        assert_eq!(message, GONE);
        // The working directory is put back.
        assert_eq!(calls[calls.len() - 2], mark("/real/."));

        // The terminal cannot be written to: nothing to look for or to put back.
        let mut system = in_a_terminal(&[&PARENT[..], &[other]].concat());
        system.read_only = true;
        let (message, calls) = split(&system, &GHOSTTY, Direction::Right, None);
        let marker = "/var/t/pixel-pane-42-332598";
        assert_eq!(message, GONE);
        assert_eq!(calls[calls.len() - 2..], [mark(marker), format!("rmdir {marker}")]);
    }

    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "Ghostty can be scripted on macOS only")]
    fn a_ghostty_pane_keeps_no_mark_when_the_script_fails() {
        let before = Prints("w1\tt1\tP1\t\t\t/a\n");
        let system = in_a_terminal(&[&PARENT[..], &[before, Fails("Error: no\n")]].concat());
        let (message, calls) = split(&system, &GHOSTTY, Direction::Right, None);
        assert_eq!(message, "controlling Ghostty failed: Error: no");
        assert_eq!(calls[calls.len() - 2..], [mark("/real/."), "rmdir /var/t/pixel-pane-42-abc123".into()]);
    }

    #[test]
    fn which_ghostty_owns_this_terminal() {
        let owner = |rows: &str| {
            let system = answering(&[Prints(""), Prints(rows)]);
            let owner = ghostty_owner(&system, &system, "/dev/ttys003").map_err(|e| e.message);
            assert_eq!(calls(&system), [ancestor("42"), run("ps", &["-axo", "pid=,ppid=,tty=,command="])]);
            owner
        };
        let ghostty = "/Applications/Ghostty.app/Contents/MacOS/ghostty";
        let two = format!(" 50 1 ?? {ghostty}\n 60 1 ?? {ghostty} --x\n");
        // Above this process, then above another on its terminal, then the only one.
        assert_eq!(owner(&format!("{two}42 60 ?? tmdr\n")), Ok(60));
        assert_eq!(owner(&format!("{two}42 1 ttys003 tmdr\n70 50 ttys003 login zsh\n")), Ok(50));
        assert_eq!(owner(&format!("50 1 ?? {ghostty}\n")), Ok(50));
        assert_eq!(
            owner("1 0 ?? /sbin/launchd\n"),
            Err("Ghostty is not running, so there is no window to script".into())
        );
        assert_eq!(
            owner(&two),
            Err("2 Ghostty processes are running (pids 50, 60) and this shell is not inside any of them, so we cannot tell which one to script".into())
        );
        let system = answering(&[NotRun(ErrorKind::TimedOut), NotRun(ErrorKind::TimedOut)]);
        assert_eq!(
            ghostty_owner(&system, &system, "/dev/ttys003"),
            Err(CannotSplit::new("Command failed: ps -axo pid=,ppid=,tty=,command=\n"))
        );
    }

    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "Ghostty can be scripted on macOS only")]
    fn why_ghostty_opens_no_pane() {
        let message = |answer| {
            let system = in_a_terminal(&[&PARENT[..], &[answer]].concat());
            split(&system, &GHOSTTY, Direction::Right, None).0
        };
        assert_eq!(
            message(Killed("")),
            "controlling Ghostty timed out — this environment may lack macOS automation permission for Ghostty"
        );
        assert_eq!(message(Fails("Error: no\n")), "controlling Ghostty failed: Error: no");
        assert_eq!(message(NotRun(ErrorKind::PermissionDenied)), "spawn osascript EACCES");

        let system = answering(&[Prints("1 ??\n")]);
        assert_eq!(split(&system, &GHOSTTY, Direction::Right, None).0, "could not work out which ghostty pane this is");
    }
}
