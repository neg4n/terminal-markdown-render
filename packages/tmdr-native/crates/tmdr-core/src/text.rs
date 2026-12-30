//! Text as the Blood build writes and reads it, where Rust's own functions differ or the choice is easy to get wrong.

/// A float in text: `1.0`, `0.5`, `1e16`, `1.5e-7`, `NaN`. The page scripts, the perf log and the JSON all get this
/// form, so floats are never written with `{}`, which leaves out the `.0`.
pub fn float(x: f64) -> String {
    format!("{x:?}")
}

/// Space, tab, line feed, form feed and carriage return.
fn is_space(c: char) -> bool {
    c.is_ascii_whitespace()
}

/// `s` without ASCII whitespace at its ends. `str::trim` also takes Unicode's, and the vertical tab.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

/// The words of `s` between ASCII whitespace.
pub fn words(s: &str) -> impl Iterator<Item = &str> {
    s.split_ascii_whitespace()
}

/// The lines of `s`: as `str::lines`, but the last line loses its carriage return even when no line feed follows.
pub fn lines(s: &str) -> impl Iterator<Item = &str> {
    s.split_terminator('\n').map(|line| line.strip_suffix('\r').unwrap_or(line))
}

/// POSIX lexical normalization, as node's path.normalize but without a trailing slash: `/a//b/../c/` is `/a/c`.
pub fn normalize_path(path: &str) -> String {
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => {
                parts.pop();
            }
            ".." if absolute => {}
            _ => parts.push(part),
        }
    }
    let joined = parts.join("/");
    match (absolute, joined.is_empty()) {
        (true, _) => format!("/{joined}"),
        (false, true) => ".".to_owned(),
        (false, false) => joined,
    }
}

/// `s` cut to at most `max` bytes, at a character's end.
pub fn head(s: &str, max: usize) -> &str {
    &s[..s.floor_char_boundary(max)]
}

#[cfg(test)]
mod tests {
    use super::*;

    // Every expectation here was printed by the Blood toolchain the renderer is built with (0.0.23).
    #[test]
    fn floats() {
        let printed = [
            (0.0, "0.0"),
            (-0.0, "-0.0"),
            (1.0, "1.0"),
            (0.1, "0.1"),
            (123456789.0, "123456789.0"),
            (1766000000000.123, "1766000000000.123"),
            (1e15, "1000000000000000.0"),
            (1e16, "1e16"),
            (1.2345678901234568e17, "1.2345678901234568e17"),
            (0.0001, "0.0001"),
            (0.00009999, "9.999e-5"),
            (1.5e-7, "1.5e-7"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e308"),
            (f64::NAN, "NaN"),
            (f64::NEG_INFINITY, "-inf"),
        ];
        for (x, text) in printed {
            assert_eq!(float(x), text);
        }
    }

    #[test]
    fn paths() {
        let normalized = [
            ("/a/../b", "/b"),
            ("/..", "/"),
            ("/a//b/", "/a/b"),
            ("/a/./b/.", "/a/b"),
            ("/", "/"),
            ("a/../..", ".."),
            ("", "."),
            ("/a/b/../../..", "/"),
            (".", "."),
            ("a/", "a"),
            ("//a", "/a"),
        ];
        for (path, expected) in normalized {
            assert_eq!(normalize_path(path), expected, "{path}");
        }
    }

    #[test]
    fn whitespace_is_ascii_without_the_vertical_tab() {
        assert_eq!(trim(" \t\r\n\u{c}a\u{c} "), "a");
        assert_eq!(trim("\u{b}a\u{a0}"), "\u{b}a\u{a0}");
        assert_eq!(words(" a\u{b}b  c ").collect::<Vec<_>>(), ["a\u{b}b", "c"]);
        assert_eq!(lines("a\r\nb\n\nc\r").collect::<Vec<_>>(), ["a", "b", "", "c"]);
        assert_eq!(lines("a\r\r\n").collect::<Vec<_>>(), ["a\r"]);
        assert_eq!(lines("").count(), 0);
    }

    #[test]
    fn a_cut_never_splits_a_character() {
        assert_eq!(head("aé", 2), "a");
        assert_eq!(head("aé", 9), "aé");
    }
}
