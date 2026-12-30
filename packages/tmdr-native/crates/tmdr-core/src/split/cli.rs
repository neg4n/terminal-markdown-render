//! Splits in the terminals that have a command line for it: kitty (`kitten @`), cmux, herdr, tty7, supacode and
//! thurm. Each follows its module in pixel's dist/terminal/terminals: the same commands with the same arguments, in
//! the same order, and the same messages, except where a comment says that pixel's do not work. Where pixel reads a
//! field of an answer that is not there, JavaScript throws a TypeError; here a missing field reads as empty.

use std::collections::HashSet;

use super::{
    CannotSplit, EnvView, PaneAsk, PaneHost, before_this_pane, js_field, js_number, js_text, js_truthy,
    json_parse_message, percent, run_tool, shell_quote, sideways,
};
use crate::cli::Direction;
use crate::engine::json::{BadJson, Json, JsonKind};
use crate::hostfs::fs_exists;
use crate::sys::{Plat, Process};
use crate::text;

/// Reads `answer` with `read`, or fails with what JSON.parse says about it.
fn read_json<'a, T>(answer: &'a str, read: impl FnOnce(Json<'a>) -> Result<T, BadJson>) -> Result<T, CannotSplit> {
    Json::parse(answer).and_then(read).map_err(|BadJson| CannotSplit::new(json_parse_message(answer)))
}

/// `${object[key]}`: a missing field reads "undefined".
fn field_or_undefined(object: Json<'_>, key: &str) -> Result<String, BadJson> {
    Ok(js_field(object, key)?.unwrap_or_else(|| "undefined".to_owned()))
}

/// The elements of an array field; none when it is missing or null.
fn list_field<'a>(object: Json<'a>, key: &str) -> Result<Vec<Json<'a>>, BadJson> {
    object.field(key)?.map_or(Ok(Vec::new()), Json::items)
}

/// As `list_field`, but none too when the field is no array.
fn array_field<'a>(object: Json<'a>, key: &str) -> Result<Vec<Json<'a>>, BadJson> {
    object.field(key)?.filter(|list| list.kind() == JsonKind::Array).map_or(Ok(Vec::new()), Json::items)
}

// ---------------------------------------------------------------------------------------------------- kitty

pub const KITTY_SETUP_HINT: &str = "kitty has remote control switched off, which is required for this feature
Add these two lines to kitty.conf (usually ~/.config/kitty/kitty.conf), then fully quit and reopen kitty:
  allow_remote_control socket-only
  listen_on unix:/tmp/kitty";

/// node's path.join for two parts.
fn join_path(base: &str, child: &str) -> String {
    text::normalize_path(&format!("{base}/{child}"))
}

/// pixel's findKitten: `kitten` on PATH, then kitty.app's, then `kitty` on PATH; the first that may be executed.
fn find_kitten(plat: &dyn Plat, env: &EnvView) -> Option<String> {
    let dirs = || env.get("PATH").split(':').filter(|dir| !dir.is_empty());
    let in_app = "Applications/kitty.app/Contents/MacOS/kitten";
    dirs()
        .map(|dir| join_path(dir, "kitten"))
        .chain([format!("/{in_app}"), join_path(env.or("HOME", "/"), in_app)])
        .chain(dirs().map(|dir| join_path(dir, "kitty")))
        .find(|candidate| plat.executable(candidate))
}

/// `kitten @ [--to <socket>]`.
struct Kitten<'a> {
    process: &'a dyn Process,
    bin: String,
    socket: Option<&'a str>,
}

impl<'a> Kitten<'a> {
    fn new(plat: &dyn Plat, process: &'a dyn Process, env: &'a EnvView) -> Result<Kitten<'a>, CannotSplit> {
        let bin = find_kitten(plat, env).ok_or_else(|| {
            CannotSplit::new("kitty's `kitten` command was not found — install kitty, or add kitten to PATH")
        })?;
        let listen = env.get("KITTY_LISTEN_ON");
        let socket = (!listen.is_empty() && !listen.starts_with("fd:")).then_some(listen);
        Ok(Kitten { process, bin, socket })
    }

    fn run(&self, args: &[&str]) -> Result<String, CannotSplit> {
        let mut full = vec!["@"];
        if let Some(socket) = self.socket {
            full.extend(["--to", socket]);
        }
        full.extend(args);
        run_tool(self.process, &self.bin, &full, None).map_err(|failed| {
            if failed.stderr.contains("Remote control is disabled") {
                return CannotSplit::new(KITTY_SETUP_HINT);
            }
            failed.into()
        })
    }

    fn tabs(&self) -> Result<Vec<KittyTab>, CannotSplit> {
        read_json(&self.run(&["ls"])?, kitty_tabs)
    }
}

/// A tab of `kitten @ ls`: its windows' ids, its layout, the layouts it allows, whether it is active, and the window
/// that has the focus when this is the tab in front.
struct KittyTab {
    windows: Vec<String>,
    layout: String,
    enabled: Vec<String>,
    active: bool,
    front: Option<String>,
}

impl KittyTab {
    fn has_window(&self, id: &str) -> bool {
        self.windows.iter().any(|window| window == id)
    }
}

fn kitty_tabs(os_windows: Json<'_>) -> Result<Vec<KittyTab>, BadJson> {
    let mut found = Vec::new();
    for os_window in os_windows.items()? {
        let tabs = list_field(os_window, "tabs")?;
        let os_active = js_field(os_window, "is_active")?.is_none_or(|active| js_truthy(Some(&active)));
        for tab in tabs {
            let active = js_truthy(js_field(tab, "is_active")?.as_deref());
            let mut windows = Vec::new();
            let mut front = None;
            for window in list_field(tab, "windows")? {
                let Some(id) = js_field(window, "id")? else { continue };
                if active && os_active && js_truthy(js_field(window, "is_active")?.as_deref()) {
                    front = Some(id.clone());
                }
                windows.push(id);
            }
            let mut enabled = Vec::new();
            for layout in list_field(tab, "enabled_layouts")? {
                enabled.extend(js_text(layout)?);
            }
            let layout = match tab.field("layout")? {
                Some(layout) if layout.kind() == JsonKind::Str => layout.as_str()?,
                _ => String::new(),
            };
            found.push(KittyTab { windows, layout, enabled, active, front });
        }
    }
    Ok(found)
}

pub(super) fn split_kitty(plat: &dyn Plat, process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    // getCurrentPane: paneById(panes, KITTY_WINDOW_ID)
    let own = ask.env.get("KITTY_WINDOW_ID");
    if own.is_empty() {
        return Err(CannotSplit::not_this_pane(PaneHost::Kitty));
    }
    let kitten = Kitten::new(plat, process, &ask.env)?;
    if !kitten.tabs()?.iter().any(|tab| tab.has_window(own)) {
        return Err(CannotSplit::not_this_pane(PaneHost::Kitty));
    }
    // ensureSplitsLayout: kitty can only place splits in a layout that has them.
    let tabs = kitten.tabs()?;
    let self_id: f64 = own.parse().unwrap_or(-1.0);
    let self_text = js_number(self_id);
    let tab = tabs.iter().find(|tab| tab.has_window(&self_text)).or_else(|| tabs.iter().find(|tab| tab.active));
    if let Some(tab) = tab {
        let has_splits = tab.enabled.iter().any(|layout| layout == "splits" || layout.starts_with("splits:"));
        if tab.layout != "splits" && has_splits {
            let target = format!("id:{self_text}");
            let mut args = vec!["goto-layout"];
            if self_id > 0.0 {
                args.extend(["--match", &target]);
            }
            args.push("splits");
            kitten.run(&args)?;
        }
    }
    // kitty splits the window that has the focus. pixel leaves it at that; here the user may have moved on since an
    // agent or a slow command started, so this window gets the focus first.
    let in_front = tabs.iter().any(|tab| tab.front.as_deref() == Some(own));
    if !in_front {
        kitten.run(&["focus-window", "--match", &format!("id:{own}")])?;
    }
    let swapped = before_this_pane(ask.direction);
    // The bias is the new window's share, but move_window swaps the windows and leaves the shares where they are.
    let bias = ask.size.map(|share| {
        let percent = (share * 100.0).round();
        format!("--bias={}", js_number(if swapped { 100.0 - percent } else { percent }))
    });
    let beside = format!("window_id:{own}");
    let mut args = vec!["launch"];
    if !in_front {
        args.extend(["--match", &beside]);
    }
    args.push(if sideways(ask.direction) { "--location=vsplit" } else { "--location=hsplit" });
    args.extend(bias.as_deref());
    args.push("--");
    args.extend(ask.command_words());
    kitten.run(&args)?;
    if swapped {
        kitten.run(&["action", "move_window", ask.direction.name()])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------- cmux

/// `cmux <args> --json --id-format both`, as JSON.
fn cmux_asked(process: &dyn Process, bin: &str, args: &[&str]) -> Result<String, CannotSplit> {
    let full = [args, &["--json", "--id-format", "both"]].concat();
    Ok(run_tool(process, bin, &full, None)?)
}

/// The string values of `list[i].id ?? list[i].ref` (or only `.id`) in the array `key` of an answer.
fn cmux_ids(answer: &str, key: &str, with_ref: bool) -> Result<Vec<String>, CannotSplit> {
    read_json(answer, |answer| {
        let mut found = Vec::new();
        if answer.kind() != JsonKind::Object {
            return Ok(found);
        }
        for item in array_field(answer, key)? {
            let mut id = js_field(item, "id")?;
            if id.is_none() && with_ref {
                id = js_field(item, "ref")?;
            }
            found.extend(id.filter(|id| js_truthy(Some(id))));
        }
        Ok(found)
    })
}

pub(super) fn split_cmux(process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let bin = ask.env.or("CMUX_BUNDLED_CLI_PATH", "cmux");
    let own = ask.env.get("CMUX_SURFACE_ID");
    // getCurrentPane: every surface of every pane, then the one this shell runs in.
    let mut found = false;
    for pane in cmux_ids(&cmux_asked(process, bin, &["list-panes"])?, "panes", true)? {
        let surfaces = cmux_asked(process, bin, &["list-pane-surfaces", "--pane", &pane])?;
        found |= cmux_ids(&surfaces, "surfaces", false)?.iter().any(|surface| surface == own);
    }
    if !found {
        return Err(CannotSplit::not_this_pane(PaneHost::Cmux));
    }
    let created = cmux_asked(process, bin, &["new-split", ask.direction.name(), "--surface", own, "--focus", "true"])?;
    let opened = read_json(&created, |created| match js_field(created, "surface_id")? {
        None => js_field(created, "surface_ref"),
        id => Ok(id),
    })?;
    let Some(surface) = opened.filter(|surface| js_truthy(Some(surface))) else {
        return Err(CannotSplit::new("cmux opened a split but did not say which surface it is"));
    };
    let line = format!("{}\\n", shell_quote(&ask.command));
    run_tool(process, bin, &["send", "--surface", &surface, "--", &line], None)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------- herdr

/// `answer.result.pane.pane_id` of a herdr answer.
fn herdr_pane_id(answer: Json<'_>) -> Result<Option<String>, BadJson> {
    let mut at = answer;
    for key in ["result", "pane"] {
        if at.kind() != JsonKind::Object {
            return Ok(None);
        }
        let Some(next) = at.field(key)? else { return Ok(None) };
        at = next;
    }
    js_field(at, "pane_id")
}

pub(super) fn split_herdr(process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let env = &ask.env;
    let bin = if env.set("HERDR_BIN_PATH") { env.get("HERDR_BIN_PATH") } else { "herdr" };
    // getCurrentPane is HERDR_PANE_ID itself; herdr splits only right and down, then swaps for left and up.
    let own = env.get("HERDR_PANE_ID");
    let native = if sideways(ask.direction) { "right" } else { "down" };
    let swapped = before_this_pane(ask.direction);
    // The ratio is the share of the place on the left or on top, which the swap below gives to the new pane. pixel
    // passes the new pane's share for all four directions.
    let ratio = ask.size.map(|share| js_number(if swapped { share } else { 1.0 - share }));
    let mut args = vec!["pane", "split", "--pane", own, "--direction", native, "--focus"];
    if let Some(ratio) = &ratio {
        args.extend(["--ratio", ratio]);
    }
    args.extend(["--right-click", "pane"]);
    let created = run_tool(process, bin, &args, None)?;
    let new_pane = read_json(&created, herdr_pane_id)?.unwrap_or_else(|| "undefined".to_owned());
    if swapped {
        run_tool(process, bin, &["pane", "swap", "--pane", &new_pane, "--direction", ask.direction.name()], None)?;
    }
    run_tool(process, bin, &["pane", "run", &new_pane, &shell_quote(&ask.command)], None)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------- tty7

/// The `pane` of each entry of an answer's `panes`, as text.
fn tty7_panes(answer: &str) -> Result<Vec<String>, CannotSplit> {
    read_json(answer, |answer| {
        if answer.kind() != JsonKind::Object {
            return Ok(Vec::new());
        }
        list_field(answer, "panes")?.into_iter().map(|pane| field_or_undefined(pane, "pane")).collect()
    })
}

pub(super) fn split_tty7(process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let raw = ask.env.get("TTY7_PANE");
    let own = raw.strip_prefix('%').unwrap_or(raw);
    if own.is_empty() {
        return Err(CannotSplit::not_this_pane(PaneHost::Tty7));
    }
    // pixel starts both listings at once; they are spawned in this order.
    let placed = tty7_panes(&run_tool(process, "tty7", &["pane", "ls", "--json"], None)?)?;
    let running = tty7_panes(&run_tool(process, "tty7", &["pane", "ls", "--all", "--json"], None)?)?;
    let lists_own = |panes: &[String]| panes.iter().any(|pane| pane == own);
    if !lists_own(&placed) || !lists_own(&running) {
        return Err(CannotSplit::not_this_pane(PaneHost::Tty7));
    }
    let axis = match ask.direction {
        Direction::Right => "--horizontal",
        Direction::Down => "--vertical",
        Direction::Left | Direction::Up => return Err(CannotSplit::new("tty7 only splits right and down")),
    };
    let target = format!("%{own}");
    let ratio = ask.size.map(|share| js_number(1.0 - share));
    let mut args = vec!["split", &target, axis];
    if let Some(ratio) = &ratio {
        args.extend(["--ratio", ratio]);
    }
    args.push("--json");
    let created = run_tool(process, "tty7", &args, None)?;
    let pane = read_json(&created, |created| field_or_undefined(created, "pane"))?;
    run_tool(process, "tty7", &["send", &format!("%{pane}"), &shell_quote(&ask.command), "--enter"], None)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------- supacode

pub const SUPACODE_BUNDLED_CLI: &str = "/Applications/supacode.app/Contents/Resources/bin/supacode";

/// The trimmed, non-empty lines of a command's answer.
fn answer_lines(process: &dyn Process, bin: &str, args: &[&str]) -> Result<Vec<String>, CannotSplit> {
    let answer = run_tool(process, bin, args, None)?;
    Ok(answer.split('\n').map(text::trim).filter(|line| !line.is_empty()).map(str::to_owned).collect())
}

pub(super) fn split_supacode(plat: &dyn Plat, process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let own = ask.env.get("SUPACODE_SURFACE_ID");
    let bundled = fs_exists(plat, SUPACODE_BUNDLED_CLI);
    let bin = if bundled && own.is_empty() { SUPACODE_BUNDLED_CLI } else { "supacode" };
    if own.is_empty() {
        return Err(CannotSplit::not_this_pane(PaneHost::Supacode));
    }
    let mut found = false;
    for tab in answer_lines(process, bin, &["tab", "list"])? {
        let surfaces = answer_lines(process, bin, &["surface", "list", "--tab", &tab])?;
        found |= surfaces.iter().any(|surface| surface == own);
    }
    if !found {
        return Err(CannotSplit::not_this_pane(PaneHost::Supacode));
    }
    let axis = match ask.direction {
        Direction::Right => "horizontal",
        Direction::Down => "vertical",
        Direction::Left | Direction::Up => return Err(CannotSplit::new("supacode only splits right and down")),
    };
    let command = shell_quote(&ask.command);
    run_tool(process, bin, &["surface", "split", "--surface", own, "--direction", axis, "--input", &command], None)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------- thurm

/// How long thurm takes to save a layout; pixel waits this long once when a live pane is not in it yet.
pub const THURM_LAYOUT_SAVE_MS: u32 = 600;

/// The id of a pane that is not on another host.
fn thurm_local_pane(pane: Json<'_>) -> Result<Option<String>, BadJson> {
    if js_truthy(js_field(pane, "host")?.as_deref()) {
        return Ok(None);
    }
    field_or_undefined(pane, "id").map(Some)
}

/// Adds the ids of a layout node's local panes, pixel's localPaneIds.
fn thurm_node_panes(node: Json<'_>, into: &mut HashSet<String>) -> Result<(), BadJson> {
    if node.kind() != JsonKind::Object {
        return Ok(());
    }
    if js_field(node, "type")?.as_deref() == Some("pane") {
        into.extend(thurm_local_pane(node)?);
        return Ok(());
    }
    for side in ["first", "second"] {
        if let Some(child) = node.field(side)? {
            thurm_node_panes(child, into)?;
        }
    }
    Ok(())
}

/// Adds the ids of one tab's local panes, pixel's tabPanes.
fn thurm_tab_panes(tab: Json<'_>, into: &mut HashSet<String>) -> Result<(), BadJson> {
    if tab.kind() != JsonKind::Object {
        return Ok(());
    }
    if let Some(root) = tab.field("root")? {
        thurm_node_panes(root, into)?;
    }
    for floating in array_field(tab, "floating")? {
        into.extend(thurm_local_pane(floating)?);
    }
    Ok(())
}

/// `thurm layout --json`: the panes that are in a tab.
fn thurm_placed(process: &dyn Process, bin: &str) -> Result<HashSet<String>, CannotSplit> {
    let answer = run_tool(process, bin, &["layout", "--json"], None)?;
    read_json(&answer, |layout| {
        let mut placed = HashSet::new();
        for key in ["windows", "workspaces"] {
            for window in array_field(layout, key)? {
                if window.kind() == JsonKind::Object {
                    for tab in list_field(window, "tabs")? {
                        thurm_tab_panes(tab, &mut placed)?;
                    }
                }
            }
        }
        if let Some(quick) = layout.field("quick")? {
            thurm_tab_panes(quick, &mut placed)?;
        }
        Ok(placed)
    })
}

/// `thurm list --json`: whether `own` is one of the live panes.
fn thurm_alive(process: &dyn Process, bin: &str, own: &str) -> Result<bool, CannotSplit> {
    let answer = run_tool(process, bin, &["list", "--json"], None)?;
    read_json(&answer, |panes| {
        let mut alive = false;
        for pane in panes.items()? {
            if js_truthy(js_field(pane, "alive")?.as_deref()) {
                alive |= field_or_undefined(pane, "id")? == own;
            }
        }
        Ok(alive)
    })
}

/// pixel's panes(): the live panes that are in a tab, then whether `own` is one of them.
fn thurm_has(process: &dyn Process, bin: &str, own: &str) -> Result<bool, CannotSplit> {
    let placed = thurm_placed(process, bin)?;
    Ok(thurm_alive(process, bin, own)? && placed.contains(own))
}

pub(super) fn split_thurm(plat: &dyn Plat, process: &dyn Process, ask: &PaneAsk) -> Result<(), CannotSplit> {
    let env = &ask.env;
    let bin = &if env.set("THURM_BIN_DIR") { join_path(env.get("THURM_BIN_DIR"), "thurm") } else { "thurm".to_owned() };
    let own = env.get("THURM_PANE_ID");
    if !thurm_has(process, bin, own)? {
        // A pane that is alive but not in the saved layout yet: wait for thurm to save it, once.
        if !thurm_alive(process, bin, own)? {
            return Err(CannotSplit::not_this_pane(PaneHost::Thurm));
        }
        plat.sleep_ms(THURM_LAYOUT_SAVE_MS);
        if !thurm_has(process, bin, own)? {
            return Err(CannotSplit::not_this_pane(PaneHost::Thurm));
        }
    }
    let share = ask.size.map(percent);
    let mut args = vec!["split", "--pane", own, "--dir", ask.direction.name()];
    if let Some(share) = &share {
        args.extend(["--size", share]);
    }
    args.push("--");
    args.extend(ask.command_words());
    run_tool(process, bin, &args, None)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::ErrorKind;

    use super::super::fake::{Answer, QUOTED, answering, env_of, in_a_terminal, run, split};
    use super::*;
    use crate::sys::FileStat;
    use crate::sys::fake::Fake;
    use Answer::{Fails, NotRun, Prints};

    const ALL: [Direction; 4] = [Direction::Right, Direction::Left, Direction::Down, Direction::Up];

    /// What a split says that gets these answers.
    fn message(env: &[(&str, &str)], direction: Direction, answers: &[Answer<'_>]) -> String {
        split(&in_a_terminal(answers), env, direction, None).0
    }

    // ---- kitty

    const KITTEN: &str = "/k/bin/kitten";
    const KITTY: [(&str, &str); 3] =
        [("KITTY_WINDOW_ID", "7"), ("PATH", "/bin::/k/bin"), ("KITTY_LISTEN_ON", "unix:/tmp/k")];

    fn kitty(answers: &[Answer<'_>]) -> Fake {
        let mut system = in_a_terminal(answers);
        system.executables = vec![KITTEN];
        system
    }

    /// Two tabs; the second is in front and has the windows 7 and 8, of which `focused` has the focus.
    fn kitty_ls(layout: &str, enabled: &str, focused: u32) -> String {
        let window = |id| format!(r#"{{"id":{id},"is_active":{}}}"#, id == focused);
        format!(
            r#"[{{"is_active":true,"tabs":[{{"windows":[{{"id":1,"is_active":true}}],"layout":"fat","enabled_layouts":["fat"]}},{{"windows":[{},{}],"layout":"{layout}","is_active":true,"enabled_layouts":{enabled}}}]}}]"#,
            window(7),
            window(8)
        )
    }

    fn at_socket(args: &[&str]) -> String {
        run(KITTEN, &[&["@", "--to", "unix:/tmp/k"], args].concat())
    }

    #[test]
    fn kitty_in_a_layout_with_splits() {
        let listed = kitty_ls("splits", r#"["splits"]"#, 7);
        let launches = [
            (Direction::Right, "--location=vsplit", "--bias=33"),
            (Direction::Down, "--location=hsplit", "--bias=33"),
            // kitty gives the bias to the second place, which the new window then leaves.
            (Direction::Left, "--location=vsplit", "--bias=67"),
            (Direction::Up, "--location=hsplit", "--bias=67"),
        ];
        for (direction, location, bias) in launches {
            let mut calls = vec![
                at_socket(&["ls"]),
                at_socket(&["ls"]),
                at_socket(&["launch", location, bias, "--", "tmdr", "it's.md"]),
            ];
            let mut answers = vec![Prints(&listed), Prints(&listed), Prints("9\n")];
            if before_this_pane(direction) {
                calls.push(at_socket(&["action", "move_window", direction.name()]));
                answers.push(Prints(""));
            }
            assert_eq!(split(&kitty(&answers), &KITTY, direction, Some(0.333)), ("ok".into(), calls));
        }
    }

    #[test]
    fn kitty_splits_the_window_the_command_runs_in() {
        let other_window = kitty_ls("splits", r#"["splits"]"#, 8);
        let here = kitty_ls("splits", r#"["splits"]"#, 7);
        let other_os_window = here.replacen(r#""is_active":true"#, r#""is_active":false"#, 1);
        for listed in [other_window, other_os_window] {
            let system = kitty(&[Prints(&listed), Prints(&listed), Prints(""), Prints("9\n")]);
            let calls = vec![
                at_socket(&["ls"]),
                at_socket(&["ls"]),
                at_socket(&["focus-window", "--match", "id:7"]),
                at_socket(&["launch", "--match", "window_id:7", "--location=vsplit", "--", "tmdr", "it's.md"]),
            ];
            assert_eq!(split(&system, &KITTY, Direction::Right, None), ("ok".into(), calls));
        }
        // An older kitty that does not say which of its own windows is active.
        let listed = here.replacen(r#""is_active":true,"#, "", 1);
        let system = kitty(&[Prints(&listed), Prints(&listed), Prints("9\n")]);
        assert_eq!(split(&system, &KITTY, Direction::Right, None).0, "ok");
    }

    #[test]
    fn kitty_in_a_layout_without_splits() {
        // The socket is a file descriptor of the shell's: this process has no use for it.
        let env = [("KITTY_WINDOW_ID", "7"), ("PATH", "/k/bin"), ("KITTY_LISTEN_ON", "fd:5")];
        let launch = run(KITTEN, &["@", "launch", "--location=vsplit", "--", "tmdr", "it's.md"]);
        let ls = run(KITTEN, &["@", "ls"]);
        for enabled in [r#"["tall","splits"]"#, r#"["splits:split_axis=auto"]"#] {
            let listed = kitty_ls("tall", enabled, 7);
            let system = kitty(&[Prints(&listed), Prints(&listed), Prints(""), Prints("")]);
            let layout = run(KITTEN, &["@", "goto-layout", "--match", "id:7", "splits"]);
            let calls = vec![ls.clone(), ls.clone(), layout, launch.clone()];
            assert_eq!(split(&system, &env, Direction::Right, None), ("ok".into(), calls));
        }
        let listed = kitty_ls("tall", r#"["tall"]"#, 7);
        let system = kitty(&[Prints(&listed), Prints(&listed), Prints("")]);
        assert_eq!(split(&system, &env, Direction::Right, None), ("ok".into(), vec![ls.clone(), ls, launch]));
    }

    #[test]
    fn where_kitten_is_found() {
        let found = |executables: &[&'static str], home: &[(&str, &str)]| {
            let mut system = answering(&[]);
            system.executables = executables.to_vec();
            let env = [&[("PATH", "/a//b/:/c")], home].concat();
            find_kitten(&system, &env_of(&env))
        };
        let app = "/Applications/kitty.app/Contents/MacOS/kitten";
        let own_app = "/Users/me/Applications/kitty.app/Contents/MacOS/kitten";
        let home = [("HOME", "/Users/me")];
        assert_eq!(found(&["/a/b/kitty", own_app, app, "/c/kitten"], &home).as_deref(), Some("/c/kitten"));
        assert_eq!(found(&["/a/b/kitty", own_app, app], &home).as_deref(), Some(app));
        assert_eq!(found(&["/a/b/kitty", own_app], &home).as_deref(), Some(own_app));
        assert_eq!(found(&["/c/kitty", "/a/b/kitty"], &home).as_deref(), Some("/a/b/kitty"));
        assert_eq!(found(&[own_app], &[]), None);
    }

    #[test]
    fn why_kitty_opens_no_pane() {
        let elsewhere = r#"[{"tabs":[{"windows":[{"id":8}]}]}]"#;
        let message = |env: &[(&str, &str)], answer| split(&kitty(&[answer]), env, Direction::Right, None).0;
        let not_here = "could not work out which kitty pane this is";
        assert_eq!(message(&KITTY, Prints("[]")), not_here);
        assert_eq!(message(&KITTY, Prints(elsewhere)), not_here);
        assert_eq!(message(&KITTY, Prints("")), "Unexpected end of JSON input");
        assert_eq!(message(&KITTY, Prints("{}")), "Unexpected token '{', \"{}\" is not valid JSON");
        assert_eq!(message(&KITTY, Fails("Error: Remote control is disabled.\n")), KITTY_SETUP_HINT);
        assert_eq!(message(&KITTY, Fails("no\n")), "Command failed: /k/bin/kitten @ --to unix:/tmp/k ls\nno\n");
        assert_eq!(
            message(&KITTY, NotRun(ErrorKind::TimedOut)),
            "Command failed: /k/bin/kitten @ --to unix:/tmp/k ls\n"
        );

        assert_eq!(split(&kitty(&[]), &[("TERM", "xterm-kitty")], Direction::Right, None), (not_here.into(), vec![]));
        assert_eq!(
            split(&in_a_terminal(&[]), &KITTY, Direction::Right, None),
            ("kitty's `kitten` command was not found — install kitty, or add kitten to PATH".into(), vec![])
        );
    }

    // ---- cmux

    #[test]
    fn cmux() {
        let env = [("CMUX_SURFACE_ID", "s1"), ("CMUX_BUNDLED_CLI_PATH", "/c/cmux")];
        let asked = |args: &[&str]| run("/c/cmux", &[args, &["--json", "--id-format", "both"]].concat());
        let panes = Prints(r#"{"panes":[{"id":"p1","ref":"pane:1"},{"id":null,"ref":"pane:2"},{}]}"#);
        for (created, surface) in [
            (r#"{"surface_id":"s2","surface_ref":"surface:2"}"#, "s2"),
            (r#"{"surface_ref":"surface:2"}"#, "surface:2"),
        ] {
            for direction in ALL {
                let system = in_a_terminal(&[
                    panes,
                    Prints(r#"{"surfaces":[{"id":"s1"}]}"#),
                    Prints("{}"),
                    Prints(created),
                    Prints(""),
                ]);
                let calls = vec![
                    asked(&["list-panes"]),
                    asked(&["list-pane-surfaces", "--pane", "p1"]),
                    asked(&["list-pane-surfaces", "--pane", "pane:2"]),
                    asked(&["new-split", direction.name(), "--surface", "s1", "--focus", "true"]),
                    // cmux itself turns the two characters \n into the Enter key.
                    run("/c/cmux", &["send", "--surface", surface, "--", &format!("{QUOTED}\\n")]),
                ];
                assert_eq!(split(&system, &env, direction, Some(0.3)), ("ok".into(), calls));
            }
        }
    }

    #[test]
    fn why_cmux_opens_no_pane() {
        let env = [("CMUX_SURFACE_ID", "s1")];
        let message = |answers: &[Answer<'_>]| message(&env, Direction::Right, answers);
        assert_eq!(message(&[Prints("5")]), "could not work out which cmux pane this is");
        assert_eq!(message(&[Prints("nope")]), "Unexpected token 'n', \"nope\" is not valid JSON");
        assert_eq!(message(&[NotRun(ErrorKind::NotFound)]), "spawn cmux ENOENT");
        let here = [Prints(r#"{"panes":[{"id":"p"}]}"#), Prints(r#"{"surfaces":[{"id":"s1"}]}"#)];
        for created in ["{}", r#"{"surface_id":"","surface_ref":"surface:2"}"#] {
            let answers = [&here[..], &[Prints(created)]].concat();
            assert_eq!(message(&answers), "cmux opened a split but did not say which surface it is");
        }
    }

    // ---- herdr

    #[test]
    fn herdr() {
        let env = [("HERDR_PANE_ID", "w1:2"), ("HERDR_BIN_PATH", "/h/herdr")];
        let created = r#"{"result":{"pane":{"pane_id":"w1:3"}}}"#;
        // The ratio is the share of the pane on the left or on top, whichever that is.
        let natives = [
            (Direction::Right, "right", "0.7"),
            (Direction::Left, "right", "0.3"),
            (Direction::Down, "down", "0.7"),
            (Direction::Up, "down", "0.3"),
        ];
        for (direction, native, ratio) in natives {
            let opened = ["pane", "split", "--pane", "w1:2", "--direction", native, "--focus"];
            let mut calls =
                vec![run("/h/herdr", &[&opened[..], &["--ratio", ratio, "--right-click", "pane"]].concat())];
            let mut answers = vec![Prints(created), Prints("")];
            if before_this_pane(direction) {
                calls.push(run("/h/herdr", &["pane", "swap", "--pane", "w1:3", "--direction", direction.name()]));
                answers.push(Prints(""));
            }
            calls.push(run("/h/herdr", &["pane", "run", "w1:3", QUOTED]));
            assert_eq!(split(&in_a_terminal(&answers), &env, direction, Some(0.3)), ("ok".into(), calls));
        }

        // Without a size, and with an answer that does not name the pane.
        for created in ["{}", "[]", r#"{"result":{"pane":5}}"#] {
            let system = in_a_terminal(&[Prints(created), Prints("")]);
            let opened =
                ["pane", "split", "--pane", "w1:2", "--direction", "right", "--focus", "--right-click", "pane"];
            let calls = vec![run("herdr", &opened), run("herdr", &["pane", "run", "undefined", QUOTED])];
            assert_eq!(split(&system, &env[..1], Direction::Right, None), ("ok".into(), calls));
        }
        assert_eq!(message(&env[..1], Direction::Right, &[Prints("")]), "Unexpected end of JSON input");
    }

    // ---- tty7

    #[test]
    fn tty7() {
        let env = [("TTY7_PANE", "%7")];
        let panes = Prints(r#"{"panes":[{"pane":6},{"pane":7}]}"#);
        for (direction, axis) in [(Direction::Right, "--horizontal"), (Direction::Down, "--vertical")] {
            let system = in_a_terminal(&[panes, panes, Prints(r#"{"pane":8}"#), Prints("")]);
            let calls = vec![
                run("tty7", &["pane", "ls", "--json"]),
                run("tty7", &["pane", "ls", "--all", "--json"]),
                run("tty7", &["split", "%7", axis, "--ratio", "0.75", "--json"]),
                run("tty7", &["send", "%8", QUOTED, "--enter"]),
            ];
            assert_eq!(split(&system, &env, direction, Some(0.25)), ("ok".into(), calls));
        }
        let system = in_a_terminal(&[panes, panes, Prints("{}"), Prints("")]);
        let calls = split(&system, &env, Direction::Right, None).1;
        assert_eq!(calls[2], run("tty7", &["split", "%7", "--horizontal", "--json"]));
        assert_eq!(calls[3], run("tty7", &["send", "%undefined", QUOTED, "--enter"]));

        for direction in [Direction::Left, Direction::Up] {
            assert_eq!(message(&env, direction, &[panes, panes]), "tty7 only splits right and down");
        }
        let not_here = "could not work out which tty7 pane this is";
        assert_eq!(message(&env, Direction::Left, &[panes, Prints("{}")]), not_here);
        assert_eq!(message(&[("TERM_PROGRAM", "tty7"), ("TTY7_PANE", "%")], Direction::Right, &[]), not_here);
        let malformed = r#"{"panes":5}"#;
        assert_eq!(
            message(&env, Direction::Right, &[Prints(malformed)]),
            r#"Unexpected token '{', "{"panes":5}" is not valid JSON"#
        );
    }

    // ---- supacode

    #[test]
    fn supacode() {
        let env = [("SUPACODE_SURFACE_ID", "s1")];
        for (direction, axis) in [(Direction::Right, "horizontal"), (Direction::Down, "vertical")] {
            let system = in_a_terminal(&[Prints(" t1\r\n\nt2\n"), Prints("s0\ns1\n"), Prints(""), Prints("")]);
            // The CLI inside the app is only for a shell that supacode did not start.
            system.files.borrow_mut().insert(SUPACODE_BUNDLED_CLI.to_owned(), FileStat::default());
            let calls = vec![
                format!("stat {SUPACODE_BUNDLED_CLI}"),
                run("supacode", &["tab", "list"]),
                run("supacode", &["surface", "list", "--tab", "t1"]),
                run("supacode", &["surface", "list", "--tab", "t2"]),
                run("supacode", &["surface", "split", "--surface", "s1", "--direction", axis, "--input", QUOTED]),
            ];
            assert_eq!(split(&system, &env, direction, Some(0.3)), ("ok".into(), calls));
        }
        let here = [Prints("t1"), Prints("s1")];
        assert_eq!(message(&env, Direction::Up, &here), "supacode only splits right and down");
        let not_here = "could not work out which supacode pane this is";
        assert_eq!(message(&env, Direction::Right, &[Prints("\n")]), not_here);
        assert_eq!(message(&[("TERM_PROGRAM", "supacode")], Direction::Right, &[]), not_here);
    }

    // ---- thurm

    const THURM: [(&str, &str); 2] = [("THURM_PANE_ID", "7"), ("THURM_BIN_DIR", "/t/x/../bin/")];
    const THURM_ALIVE: &str = r#"[{"id":7,"alive":true},{"id":8,"alive":false}]"#;

    fn thurm(args: &[&str]) -> String {
        run("/t/bin/thurm", args)
    }

    #[test]
    fn thurm_wherever_the_pane_is() {
        let root = r#"{"type":"split","first":{"type":"pane","id":1},"second":{"type":"pane","id":7}}"#;
        let layouts = [
            format!(r#"{{"windows":[{{"tabs":[{{"root":{root}}}]}}]}}"#),
            format!(r#"{{"windows":[],"workspaces":[{{"tabs":[{{"root":{root}}}]}}]}}"#),
            r#"{"windows":[{"tabs":[{"root":{"type":"pane","id":1},"floating":[{"id":7}]}]}]}"#.to_owned(),
            r#"{"windows":[],"quick":{"root":{"type":"pane","id":7}}}"#.to_owned(),
        ];
        for (layout, direction) in layouts.iter().zip(ALL) {
            let system = in_a_terminal(&[Prints(layout), Prints(THURM_ALIVE), Prints("")]);
            let calls = vec![
                thurm(&["layout", "--json"]),
                thurm(&["list", "--json"]),
                thurm(&["split", "--pane", "7", "--dir", direction.name(), "--size", "33", "--", "tmdr", "it's.md"]),
            ];
            assert_eq!(split(&system, &THURM, direction, Some(0.333)), ("ok".into(), calls), "{layout}");
        }
    }

    #[test]
    fn thurm_is_waited_for_once() {
        let saved = Prints(r#"{"windows":[{"tabs":[{"root":{"type":"pane","id":7}}]}]}"#);
        // The pane 7 of another host is not this one.
        let unsaved = Prints(r#"{"windows":[{"tabs":[{"root":{"type":"pane","id":7,"host":"h"}}]}]}"#);
        let alive = Prints(THURM_ALIVE);
        let looked = [thurm(&["layout", "--json"]), thurm(&["list", "--json"])];
        let waited = [&looked[..], &looked[1..], &["sleep_ms 600".into()], &looked].concat();

        let system = in_a_terminal(&[unsaved, alive, alive, saved, alive, Prints("")]);
        let opened = thurm(&["split", "--pane", "7", "--dir", "right", "--", "tmdr", "it's.md"]);
        assert_eq!(split(&system, &THURM, Direction::Right, None), ("ok".into(), [&waited[..], &[opened]].concat()));

        let not_here = "could not work out which thurm pane this is";
        let system = in_a_terminal(&[unsaved, alive, alive, unsaved, alive]);
        assert_eq!(split(&system, &THURM, Direction::Right, None), (not_here.into(), waited));
        // A pane that is not alive is not waited for.
        assert_eq!(message(&THURM, Direction::Right, &[saved, Prints("[]"), Prints("[]")]), not_here);
        assert_eq!(message(&THURM, Direction::Right, &[Prints("")]), "Unexpected end of JSON input");
        assert_eq!(
            message(&THURM, Direction::Right, &[saved, Prints("{}")]),
            "Unexpected token '{', \"{}\" is not valid JSON"
        );
    }
}
