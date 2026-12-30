//! The simulated system as the tests of the splits use it: programs that answer from a script.

use std::io::ErrorKind;

use super::{CannotSplit, EnvView, TOOL_TIMEOUT_MS, open_pane};
use crate::cli::Direction;
use crate::sys::fake::Fake;
use crate::sys::{Exit, Output};

/// What a program does when it is run.
#[derive(Clone, Copy, Debug)]
pub enum Answer<'a> {
    /// Prints this and exits with 0.
    Prints(&'a str),
    /// Prints "some", writes this to stderr and exits with 1.
    Fails(&'a str),
    /// A signal ends it after it wrote this to stderr.
    Killed(&'a str),
    /// It cannot be run, or its time is up.
    NotRun(ErrorKind),
}

impl Answer<'_> {
    fn run(self) -> Result<Output, ErrorKind> {
        let (exit, stdout, stderr) = match self {
            Answer::Prints(stdout) => (Exit::Code(0), stdout, ""),
            Answer::Fails(stderr) => (Exit::Code(1), "some", stderr),
            Answer::Killed(stderr) => (Exit::Signal(15), "", stderr),
            Answer::NotRun(kind) => return Err(kind),
        };
        Ok(Output { exit, stdout: stdout.to_owned(), stderr: stderr.to_owned() })
    }
}

/// A system whose programs give these answers, in order.
pub fn answering(answers: &[Answer<'_>]) -> Fake {
    let system = Fake::default();
    system.runs.borrow_mut().extend(answers.iter().map(|answer| answer.run()));
    system
}

/// As `answering`, for `split`: this process runs in the terminal /dev/ttys003.
pub fn in_a_terminal(answers: &[Answer<'_>]) -> Fake {
    answering(&[&[Answer::Prints("1 ttys003\n")], answers].concat())
}

/// The call that runs `bin`.
pub fn run(bin: &str, args: &[&str]) -> String {
    format!("run {bin} {args:?} None {TOOL_TIMEOUT_MS}")
}

/// The call that runs `bin` with `input` on its stdin.
pub fn run_with_input(bin: &str, args: &[&str], input: &str) -> String {
    format!("run {bin} {args:?} {:?} {TOOL_TIMEOUT_MS}", Some(input))
}

/// The calls so far. Fails the test when a program that should have run did not.
pub fn calls(system: &Fake) -> Vec<String> {
    assert_eq!(system.runs.borrow().len(), 0, "answers that nothing asked for");
    system.calls()
}

/// Opens a pane for the command `tmdr "it's.md"`. Answers its message, or "ok", and the calls after the one that looks
/// for the caller's terminal.
pub fn split(system: &Fake, env: &[(&str, &str)], direction: Direction, size: Option<f64>) -> (String, Vec<String>) {
    let command = vec!["tmdr".to_owned(), "it's.md".to_owned()];
    let said = said(open_pane(system, system, system, env_of(env), command, direction, size));
    let mut calls = calls(system);
    assert_eq!(calls.remove(0), run("ps", &["-o", "ppid=,tty=", "-p", "42"]));
    (said, calls)
}

/// The command of `split` as one line for a shell.
pub const QUOTED: &str = r"tmdr 'it'\''s.md'";

pub fn said(result: Result<(), CannotSplit>) -> String {
    result.map_or_else(|failed| failed.to_string(), |()| "ok".to_owned())
}

pub fn env_of(pairs: &[(&str, &str)]) -> EnvView {
    EnvView { vars: pairs.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect() }
}
