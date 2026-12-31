//! The command line, as src/cli.ts and src/args.ts read it: node's parseArgs rules, the same usage text, error
//! strings and exit codes. The npm package's launcher reads --renderer and takes it off the command line.

use crate::hostfs::{fs_realpath, fs_stat};
use crate::sys::{Plat, Stdio};
use crate::text;

pub const USAGE: &str = "usage: terminal-markdown-render <file.md> [--split right|left|down|up] [--size <0.2-0.95>]
       terminal-markdown-render --skill

Previews a Markdown file in this terminal pane. With --split, or when stdout is
not a terminal, the preview opens in a new pane next to this one.

tmdr is a shorter name for the same command.

AI agents: run terminal-markdown-render --skill to print the usage guidelines.

Keys: q or ctrl+c quits. ctrl+o, alt+left or ctrl+[ goes back to the document or
heading a link came from, and ctrl+i, alt+right or ctrl+] goes forward again. In
the outline's filter field, q types.

The system's WebKit draws the page on Apple silicon Macs with macOS 15 or later
and on x64 Linux with WPE WebKit 2.54 or later. Chromium does everywhere else.
--renderer native or --renderer pixel (Chromium), or TMDR_RENDERER with the same
word, overrides that.
";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CommandLine {
    pub split: Option<String>,
    pub size: Option<String>,
    pub help: bool,
    pub skill: bool,
    pub positionals: Vec<String>,
}

/// What parseArgs throws, as its message.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ArgsError {
    #[error(
        "Unknown option '{0}'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"{0}\""
    )]
    UnknownOption(String),
    #[error("Option '{0}' does not take an argument")]
    TakesNoValue(&'static str),
    #[error("Option '{0} <value>' argument missing")]
    ValueMissing(&'static str),
    #[error(
        "Option '{0}' argument is ambiguous.\nDid you forget to specify the option argument for '{0}'?\nTo specify an option argument starting with a dash use '{0}=-XYZ'."
    )]
    ValueAmbiguous(&'static str),
}

/// node:util parseArgs with tmdr's options: --split and --size take a string, -h/--help and --skill are flags.
pub fn parse_command_line(args: &[String]) -> Result<CommandLine, ArgsError> {
    let mut cl = CommandLine::default();
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        if arg == "--" {
            cl.positionals.extend(rest.cloned());
            break;
        }
        if arg.starts_with("--") {
            let (name, inline) = match arg.split_once('=') {
                Some((name, value)) => (name, Some(value)),
                None => (arg.as_str(), None),
            };
            match name {
                "--help" if inline.is_some() => return Err(ArgsError::TakesNoValue("-h, --help")),
                "--skill" if inline.is_some() => return Err(ArgsError::TakesNoValue("--skill")),
                "--help" => cl.help = true,
                "--skill" => cl.skill = true,
                "--split" => cl.split = Some(option_value("--split", inline, &mut rest)?),
                "--size" => cl.size = Some(option_value("--size", inline, &mut rest)?),
                _ => return Err(ArgsError::UnknownOption(name.to_owned())),
            }
        } else if let Some(letters) = arg.strip_prefix('-').filter(|letters| !letters.is_empty()) {
            if let Some(unknown) = letters.chars().find(|letter| *letter != 'h') {
                return Err(ArgsError::UnknownOption(format!("-{unknown}")));
            }
            cl.help = true;
        } else {
            cl.positionals.push(arg.clone());
        }
    }
    Ok(cl)
}

fn option_value(
    name: &'static str,
    inline: Option<&str>,
    rest: &mut std::slice::Iter<'_, String>,
) -> Result<String, ArgsError> {
    if let Some(value) = inline {
        return Ok(value.to_owned());
    }
    let next = rest.next().ok_or(ArgsError::ValueMissing(name))?;
    if next.starts_with('-') && next.len() > 1 {
        return Err(ArgsError::ValueAmbiguous(name));
    }
    Ok(next.clone())
}

/// path.resolve against the working directory.
pub fn resolve_path(plat: &dyn Plat, input: &str) -> String {
    if input.starts_with('/') {
        return text::normalize_path(input);
    }
    let cwd = fs_realpath(plat, ".").unwrap_or_else(|_| "/".to_owned());
    text::normalize_path(&format!("{cwd}/{input}"))
}

/// Why a file on the command line cannot be previewed (fileProblem of args.ts).
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum FileProblem {
    #[error("not a file: {0}")]
    NotAFile(String),
    #[error("not a file: {0} (a symlink to a missing target)")]
    DanglingLink(String),
    #[error("no such file: {0}")]
    Missing(String),
}

pub fn file_problem(plat: &dyn Plat, file: &str) -> Result<(), FileProblem> {
    match fs_stat(plat, file, true) {
        Ok(st) if st.is_file() => Ok(()),
        Ok(_) => Err(FileProblem::NotAFile(file.to_owned())),
        Err(_) if fs_stat(plat, file, false).is_ok() => Err(FileProblem::DanglingLink(file.to_owned())),
        Err(_) => Err(FileProblem::Missing(file.to_owned())),
    }
}

/// Where a new pane goes, seen from this one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Right,
    Left,
    Down,
    Up,
}

impl Direction {
    /// A value of --split.
    pub fn parse(raw: &str) -> Option<Direction> {
        match raw {
            "right" => Some(Direction::Right),
            "left" => Some(Direction::Left),
            "down" => Some(Direction::Down),
            "up" => Some(Direction::Up),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Direction::Right => "right",
            Direction::Left => "left",
            Direction::Down => "down",
            Direction::Up => "up",
        }
    }
}

/// Number(raw): 0 for blank text, -1 for what Number would read as NaN (always out of range here).
fn size_value(raw: &str) -> f64 {
    let trimmed = raw.trim_matches(|c: char| c.is_ascii_whitespace() || c == '\u{b}');
    if trimmed.is_empty() { 0.0 } else { trimmed.parse().unwrap_or(-1.0) }
}

/// A value of --size: Number(raw) when it is between 0.2 and 0.95.
pub fn parse_size(raw: &str) -> Option<f64> {
    Some(size_value(raw)).filter(|value| (0.2..=0.95).contains(value))
}

/// Writes `terminal-markdown-render: <message>` to stderr and answers the exit code, 1.
pub fn cli_fail(stdio: &dyn Stdio, message: impl std::fmt::Display) -> u8 {
    stdio.print_err(&format!("terminal-markdown-render: {message}"));
    1
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<CommandLine, ArgsError> {
        let args: Vec<String> = args.iter().map(|&arg| arg.to_owned()).collect();
        parse_command_line(&args)
    }

    fn message(args: &[&str]) -> String {
        parse(args).unwrap_err().to_string()
    }

    #[test]
    fn parse_args_rules() {
        let cl = parse(&["--split=right", "a.md", "--", "-b"]).unwrap();
        assert_eq!(cl.split.as_deref(), Some("right"));
        assert_eq!(cl.positionals, ["a.md", "-b"]);
        assert!(parse(&["-hh"]).unwrap().help);
        assert_eq!(parse(&["-"]).unwrap().positionals, ["-"]);
        assert_eq!(parse(&["--size", "-"]).unwrap().size.as_deref(), Some("-"));
    }

    #[test]
    fn parse_args_messages() {
        assert_eq!(message(&["--split"]), "Option '--split <value>' argument missing");
        assert_eq!(
            message(&["-x"]),
            "Unknown option '-x'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"-x\""
        );
        assert_eq!(message(&["--help=1"]), "Option '-h, --help' does not take an argument");
        assert_eq!(
            message(&["--size", "-1"]),
            "Option '--size' argument is ambiguous.\nDid you forget to specify the option argument for '--size'?\nTo specify an option argument starting with a dash use '--size=-XYZ'."
        );
        assert!(message(&["--nope=1"]).starts_with("Unknown option '--nope'."));
    }

    #[test]
    fn sizes() {
        assert_eq!(parse_size(" 0.5 "), Some(0.5));
        assert_eq!(parse_size("5e-1"), Some(0.5));
        for raw in ["1", "", "abc", "nan", "inf"] {
            assert_eq!(parse_size(raw), None, "{raw}");
        }
    }
}
