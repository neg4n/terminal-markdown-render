//! What the program does for its command line: `tmdr <file>` and the flags of src/cli.ts, and the checks that have
//! flags of their own.

use crate::app::{App, Mode};
use crate::cli::{Direction, USAGE, cli_fail, file_problem, parse_command_line, parse_size, resolve_path};
use crate::engine::bridge::ALL_OPS;
use crate::engine::selftest::protocol_mismatches;
use crate::engine::tells::TELL_NAMES;
use crate::hostfs::fs_realpath;
use crate::smoke::smoke;
use crate::split::{EnvView, graphics_unchecked, open_pane, tmux_passthrough_off, wait_for_tmux_pane};
use crate::sys::{Asset, Fd, Sys};
use crate::term::session::{Device, TMUX_MESSAGE};

/// How long the runs without a terminal may take.
const LIMIT_MS: f64 = 60000.0;

/// Runs the program with the arguments after its own name, and answers its exit code.
pub fn main(sys: Sys<'_>, args: &[String]) -> u8 {
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    match words[..] {
        // For src/native-binary.ts: exits 0 when the web engine starts on this machine, else 1. Leaves the terminal alone.
        ["--can-draw"] => match sys.web.start() {
            Ok(()) => 0,
            Err(why) => cli_fail(sys.stdio, why),
        },
        ["--smoke", ..] => match sys.web.start() {
            Ok(()) => smoke(sys.web, sys.stdio),
            Err(why) => cli_fail(sys.stdio, why),
        },
        ["--asset", number, ..] => {
            if let Some(asset) = Asset::PRINTED.get(number.parse().unwrap_or(0)) {
                sys.stdio.print_out(sys.assets.text(*asset));
            }
            0
        }
        ["--bridge-selftest"] => bridge_selftest(sys, "README.md"),
        ["--bridge-selftest", file, ..] => bridge_selftest(sys, file),
        ["--dump-html", file, ..] => dump_html(sys, file),
        _ => cli(sys, args).unwrap_or_else(|message| cli_fail(sys.stdio, message)),
    }
}

/// `tmdr <file>` and the flags of src/cli.ts. The error is the message that cli_fail prints.
fn cli(sys: Sys<'_>, args: &[String]) -> Result<u8, String> {
    let Sys { plat, assets, env, process, stdio, .. } = sys;
    let cl = parse_command_line(args).map_err(|why| format!("{why}\n\n{}", USAGE.trim_end()))?;
    if cl.skill {
        stdio.print_out(assets.text(Asset::Skill));
        return Ok(0);
    }
    if cl.help {
        stdio.print_out(USAGE);
        return Ok(0);
    }
    let [file] = &cl.positionals[..] else { return Err(USAGE.trim_end().to_owned()) };
    let split = match &cl.split {
        Some(raw) => {
            Some(Direction::parse(raw).ok_or_else(|| format!("invalid --split {raw} (right, left, down, up)"))?)
        }
        None => None,
    };
    let size = match &cl.size {
        Some(raw) => {
            Some(parse_size(raw).ok_or_else(|| format!("invalid --size {raw} (fraction between 0.2 and 0.95)"))?)
        }
        None => None,
    };
    let file = resolve_path(plat, file);
    file_problem(plat, &file).map_err(|problem| problem.to_string())?;
    // A socket is the terminal already, whatever stdout is.
    let has_terminal = Device::given(env) != Device::Tty || plat.isatty(Fd::STDOUT);
    let env = EnvView::of_process(env);
    if split.is_some() || !has_terminal {
        // The new pane runs this binary on the file, and this process ends.
        let me = process.self_path().map_err(|why| format!("cannot find this program's path: {why}"))?;
        let direction = split.unwrap_or(Direction::Right);
        open_pane(plat, assets, process, env, vec![me, file], direction, size).map_err(|why| why.to_string())?;
        return Ok(0);
    }
    if size.is_some() {
        return Err("--size needs --split, without it the preview takes over this pane".to_owned());
    }
    // At the other end of a socket is no pane of tmux, whatever the environment says.
    if Device::given(sys.env) == Device::Tty {
        // As src/cli.ts's imageProblem, before the terminal is taken.
        if !graphics_unchecked(&env) && tmux_passthrough_off(process, &env) {
            return Err(TMUX_MESSAGE.to_owned());
        }
        wait_for_tmux_pane(plat, process, stdio, &env);
    }
    preview(sys, &file)
}

/// The preview in this pane.
fn preview(sys: Sys<'_>, file: &str) -> Result<u8, String> {
    let mut app = App::new(sys, Mode::Preview, file);
    app.debug = debug(sys);
    sys.web.start().map_err(|why| why.to_string())?;
    app.start_screen().map_err(|errno| format!("cannot use the terminal: {errno}"))?;
    app.open_views();
    Ok(app.run(None))
}

/// `tmdr --dump-html <file>`: the engine alone renders the file and writes the page's HTML to stdout.
fn dump_html(sys: Sys<'_>, file: &str) -> u8 {
    // A missing file is the engine's to report: dumpHtml renders the notice page, as Node does.
    let file = resolve_path(sys.plat, file);
    if let Err(why) = sys.web.start() {
        return cli_fail(sys.stdio, why);
    }
    let mut app = App::new(sys, Mode::Dump, &file);
    app.debug = debug(sys);
    app.open_views();
    app.run(Some(LIMIT_MS))
}

/// `tmdr --bridge-selftest [file]`: compares protocol.ts with the runtime, then runs the engine-side checks.
fn bridge_selftest(sys: Sys<'_>, file: &str) -> u8 {
    let mismatches = protocol_mismatches(sys.assets.text(Asset::Protocol));
    for mismatch in &mismatches {
        sys.stdio.print_err(&format!("FAIL protocol: {mismatch}"));
    }
    if mismatches.is_empty() {
        sys.stdio.print_err(&format!(
            "ok   protocol.ts lists {} calls and {} events, as the runtime does",
            ALL_OPS.len(),
            TELL_NAMES.len(),
        ));
    }
    let file = fs_realpath(sys.plat, file).unwrap_or_else(|_| file.to_owned());
    if let Err(why) = sys.web.start() {
        return cli_fail(sys.stdio, why);
    }
    let mut app = App::new(sys, Mode::Selftest, &file);
    app.open_views();
    let code = app.run(Some(LIMIT_MS));
    if mismatches.is_empty() { code } else { 1 }
}

fn debug(sys: Sys<'_>) -> bool {
    sys.env.var_non_empty("TMDR_DEBUG").is_some()
}
