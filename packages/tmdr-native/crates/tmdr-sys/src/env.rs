//! The process's environment and its standard output and error.

use std::io::Write as _;

use tmdr_core::sys::{Env, Stdio};

pub struct LiveEnv;

impl Env for LiveEnv {
    fn var(&self, name: &str) -> Option<String> {
        std::env::var(name).ok()
    }

    fn vars(&self) -> Vec<(String, String)> {
        let text = |s: std::ffi::OsString| s.to_string_lossy().into_owned();
        std::env::vars_os().map(|(name, value)| (text(name), text(value))).collect()
    }
}

pub struct LiveStdio;

impl Stdio for LiveStdio {
    fn print_out(&self, text: &str) {
        let mut out = std::io::stdout().lock();
        let _ = out.write_all(text.as_bytes()).and_then(|()| out.flush());
    }

    fn print_err(&self, line: &str) {
        // One write, so that lines of several processes do not mix.
        let _ = std::io::stderr().lock().write_all(format!("{line}\n").as_bytes());
    }
}
