//! The chord table the engine sent (`keys.table`) and the `typing` flag the page view reports (`{t:"typing"}` from
//! page-native.ts). A lookup, no policy: the engine computed every chord by calling the real commandFor.

use std::collections::HashMap;

use crate::engine::json::{BadJson, Json};

/// Key codes: a Unicode code point, or one of these.
pub const KEY_ENTER: u32 = 13;
pub const KEY_TAB: u32 = 9;
pub const KEY_BACKSPACE: u32 = 127;
pub const KEY_ESCAPE: u32 = 27;
pub const KEY_SPACE: u32 = 32;
pub const KEY_INSERT: u32 = 57348;
pub const KEY_DELETE: u32 = 57349;
pub const KEY_LEFT: u32 = 57350;
pub const KEY_RIGHT: u32 = 57351;
pub const KEY_UP: u32 = 57352;
pub const KEY_DOWN: u32 = 57353;
pub const KEY_PAGE_UP: u32 = 57354;
pub const KEY_PAGE_DOWN: u32 = 57355;
pub const KEY_HOME: u32 = 57356;
pub const KEY_END: u32 = 57357;
pub const KEY_F1: u32 = 57364;
/// The first function key that has no code here.
pub const KEY_F13: u32 = KEY_F1 + 12;

/// Bits of a modifier set.
pub const MOD_SHIFT: u8 = 1;
pub const MOD_ALT: u8 = 2;
pub const MOD_CTRL: u8 = 4;
pub const MOD_SUPER: u8 = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyKind {
    Press,
    Repeat,
    Release,
}

/// What the runtime does with a key event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    ToPage,
    Quit,
    Older,
    Newer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ChordAction {
    verdict: Verdict,
    while_typing: bool,
}

/// A key code and which of shift, alt and ctrl are down.
type Chord = (u32, u8);

fn chord(code: u32, mods: u8) -> Chord {
    (code, mods & (MOD_SHIFT | MOD_ALT | MOD_CTRL))
}

/// Why the engine's table was refused, as the call's error message.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum BadKeyTable {
    #[error("keys.table: the chords are not a list of Chord")]
    NotChords(#[from] BadJson),
    #[error("keys.table: unknown key name {0}")]
    UnknownKey(String),
    #[error("keys.table: unknown command {0}")]
    UnknownCommand(String),
}

/// pixel's key name as tmdr's neutral key code.
pub fn key_code_of(name: &str) -> Option<u32> {
    Some(match name {
        "left" => KEY_LEFT,
        "right" => KEY_RIGHT,
        "up" => KEY_UP,
        "down" => KEY_DOWN,
        "tab" => KEY_TAB,
        "enter" | "return" => KEY_ENTER,
        "escape" | "esc" => KEY_ESCAPE,
        "space" => KEY_SPACE,
        "backspace" => KEY_BACKSPACE,
        "delete" => KEY_DELETE,
        "insert" => KEY_INSERT,
        "pageup" => KEY_PAGE_UP,
        "pagedown" => KEY_PAGE_DOWN,
        "home" => KEY_HOME,
        "end" => KEY_END,
        _ => return function_key(name).or_else(|| single_char(name)),
    })
}

fn function_key(name: &str) -> Option<u32> {
    let n: u32 = name.strip_prefix('f')?.parse().ok()?;
    (1..=12).contains(&n).then(|| KEY_F1 + n - 1)
}

fn single_char(name: &str) -> Option<u32> {
    let mut chars = name.chars();
    let c = chars.next()?;
    chars.next().is_none().then(|| c.to_ascii_lowercase().into())
}

#[derive(Clone, Debug)]
pub struct KeyTable {
    chords: HashMap<Chord, ChordAction>,
    typing: bool,
}

impl KeyTable {
    /// Until the engine sends its table, q and ctrl+c quit, so the preview can always be left.
    pub fn initial() -> KeyTable {
        let quit = |while_typing| ChordAction { verdict: Verdict::Quit, while_typing };
        let chords = HashMap::from([(chord('q'.into(), 0), quit(false)), (chord('c'.into(), MOD_CTRL), quit(true))]);
        KeyTable { chords, typing: false }
    }

    /// Replaces the table with the engine's chords (`Chord[]` of protocol.ts); a table with a fault changes nothing.
    pub fn replace(&mut self, chords_json: &str) -> Result<(), BadKeyTable> {
        let mut fresh = HashMap::new();
        // Of several unknown names the last one is reported, and a list that is not one of chords before any.
        let mut unknown = None;
        for c in Json::parse(chords_json)?.items()? {
            let name = c.str_field("key")?;
            let mut mods = 0;
            for (field, bit) in [("ctrl", MOD_CTRL), ("alt", MOD_ALT), ("shift", MOD_SHIFT)] {
                if c.bool_field(field)? {
                    mods |= bit;
                }
            }
            let command = c.str_field("command")?;
            let while_typing = c.bool_field("whileTyping")?;
            let verdict = match command.as_str() {
                "quit" => Verdict::Quit,
                "older" => Verdict::Older,
                "newer" => Verdict::Newer,
                _ => {
                    unknown = Some(BadKeyTable::UnknownCommand(command));
                    Verdict::ToPage
                }
            };
            match key_code_of(&name) {
                Some(code) => {
                    fresh.insert(chord(code, mods), ChordAction { verdict, while_typing });
                }
                None => unknown = Some(BadKeyTable::UnknownKey(name)),
            }
        }
        if let Some(unknown) = unknown {
            return Err(unknown);
        }
        self.chords = fresh;
        Ok(())
    }

    pub fn set_typing(&mut self, typing: bool) {
        self.typing = typing;
    }

    pub fn typing(&self) -> bool {
        self.typing
    }

    /// What a key event does. Releases, super and ctrl+alt always go to the page.
    pub fn verdict(&self, code: u32, mods: u8, kind: KeyKind) -> Verdict {
        let both = MOD_CTRL | MOD_ALT;
        if kind == KeyKind::Release || mods & MOD_SUPER != 0 || mods & both == both {
            return Verdict::ToPage;
        }
        match self.chords.get(&chord(code, mods)) {
            Some(action) if action.while_typing || !self.typing => action.verdict,
            _ => Verdict::ToPage,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const Q: u32 = 'q' as u32;
    const C: u32 = 'c' as u32;
    const O: u32 = 'o' as u32;

    #[test]
    fn the_engines_chords_decide_and_typing_lets_q_through() {
        let mut t = KeyTable::initial();
        assert_eq!(t.verdict(Q, 0, KeyKind::Press), Verdict::Quit);
        t.replace(r#"[{"key":"q","ctrl":false,"alt":false,"shift":false,"whileTyping":false,"command":"quit"},{"key":"o","ctrl":true,"alt":false,"shift":false,"whileTyping":true,"command":"older"},{"key":"left","ctrl":false,"alt":true,"shift":false,"whileTyping":false,"command":"older"},{"key":"]","ctrl":true,"alt":false,"shift":false,"whileTyping":true,"command":"newer"}]"#)
            .unwrap();
        assert_eq!(t.verdict(Q, 0, KeyKind::Press), Verdict::Quit);
        assert_eq!(t.verdict(Q, 0, KeyKind::Release), Verdict::ToPage);
        assert_eq!(t.verdict(Q, MOD_SHIFT, KeyKind::Press), Verdict::ToPage);
        assert_eq!(t.verdict(O, MOD_CTRL, KeyKind::Repeat), Verdict::Older);
        assert_eq!(t.verdict(KEY_LEFT, MOD_ALT, KeyKind::Press), Verdict::Older);
        assert_eq!(t.verdict(']'.into(), MOD_CTRL, KeyKind::Press), Verdict::Newer);
        assert_eq!(t.verdict(C, MOD_CTRL, KeyKind::Press), Verdict::ToPage);
        t.set_typing(true);
        assert_eq!(t.verdict(Q, 0, KeyKind::Press), Verdict::ToPage);
        assert_eq!(t.verdict(O, MOD_CTRL, KeyKind::Press), Verdict::Older);
    }

    #[test]
    fn a_table_with_a_fault_changes_nothing() {
        let mut t = KeyTable::initial();
        let mut why = |json: &str| t.replace(json).unwrap_err().to_string();
        assert_eq!(why(r#"[{"key":"hyper","command":"quit"}]"#), "keys.table: unknown key name hyper");
        assert_eq!(why(r#"[{"key":"a","command":"fly"}]"#), "keys.table: unknown command fly");
        assert_eq!(why(r#"{"key":"a"}"#), "keys.table: the chords are not a list of Chord");
        assert_eq!(why(r#"[{"key":"hyper"},1]"#), "keys.table: the chords are not a list of Chord");
        assert_eq!(t.verdict(Q, 0, KeyKind::Press), Verdict::Quit);
    }

    #[test]
    fn key_names() {
        let codes = [
            ("f1", Some(KEY_F1)),
            ("f12", Some(KEY_F1 + 11)),
            ("f13", None),
            ("f", Some(u32::from('f'))),
            ("A", Some(u32::from('a'))),
            ("é", Some(u32::from('é'))),
            ("ab", None),
            ("", None),
        ];
        for (name, code) in codes {
            assert_eq!(key_code_of(name), code, "{name}");
        }
    }
}
