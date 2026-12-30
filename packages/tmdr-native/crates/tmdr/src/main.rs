//! tmdr: previews a Markdown file in this terminal pane. Puts the live system together and runs tmdr_core on it.

mod assets;

use std::process::ExitCode;

use tmdr_core::commands;
use tmdr_core::sys::Sys;
use tmdr_sys::{LiveEnv, LivePlat, LiveProcess, LiveStdio, LiveWeb, MainThread, note_panics};

use crate::assets::LiveAssets;

fn main() -> ExitCode {
    note_panics();
    let main = MainThread::new().expect("main runs on the main thread");
    let args: Vec<String> = std::env::args_os().skip(1).map(|arg| arg.to_string_lossy().into_owned()).collect();
    let web = LiveWeb::new(main);
    let plat = LivePlat::new(main);
    let sys =
        Sys { web: &web, plat: &plat, assets: &LiveAssets, env: &LiveEnv, process: &LiveProcess, stdio: &LiveStdio };
    ExitCode::from(commands::main(sys, &args))
}
