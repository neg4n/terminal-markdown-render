//! JSON of the engine protocol and of the terminals' command lines: small writers, and a reader that hands out the
//! exact text of a value.

use std::borrow::Cow;
use std::fmt;

use serde::Deserialize;
use serde::de::{Deserializer, IgnoredAny, MapAccess, Visitor};
use serde_json::value::RawValue;

use crate::text;

/// `s` as a JSON string literal.
pub fn jstr(s: &str) -> String {
    serde_json::to_string(s).expect("a string is always JSON")
}

pub fn jbool(b: bool) -> &'static str {
    if b { "true" } else { "false" }
}

/// A list of strings as a JSON array.
pub fn jstrs<S: AsRef<str>>(items: &[S]) -> String {
    let items: Vec<String> = items.iter().map(|s| jstr(s.as_ref())).collect();
    format!("[{}]", items.join(","))
}

/// A JSON number for a float; JSON has no NaN or infinity.
pub fn jnum(x: f64) -> String {
    if x.is_finite() { text::float(x) } else { "0".to_owned() }
}

/// Text that is not the JSON it should be.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("not the JSON expected")]
pub struct BadJson;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JsonKind {
    Null,
    Bool,
    Number,
    Str,
    Array,
    Object,
}

/// One JSON value, as its text in the document. What follows the value in the text it was read from is ignored.
#[derive(Clone, Copy, Debug)]
pub struct Json<'a> {
    raw: &'a str,
}

impl<'a> Json<'a> {
    pub fn parse(text: &'a str) -> Result<Json<'a>, BadJson> {
        let mut values = serde_json::Deserializer::from_str(text).into_iter::<&'a RawValue>();
        match values.next() {
            Some(Ok(value)) => Ok(Json { raw: value.get() }),
            _ => Err(BadJson),
        }
    }

    /// The value's exact text.
    pub fn raw(self) -> &'a str {
        self.raw
    }

    pub fn kind(self) -> JsonKind {
        match self.raw.as_bytes()[0] {
            b'n' => JsonKind::Null,
            b't' | b'f' => JsonKind::Bool,
            b'"' => JsonKind::Str,
            b'[' => JsonKind::Array,
            b'{' => JsonKind::Object,
            _ => JsonKind::Number,
        }
    }

    pub fn as_str(self) -> Result<String, BadJson> {
        if self.kind() != JsonKind::Str {
            return Err(BadJson);
        }
        match serde_json::from_str(self.raw) {
            Ok(text) => Ok(text),
            Err(_) => unpaired_surrogates(self.raw),
        }
    }

    pub fn as_f64(self) -> Result<f64, BadJson> {
        if self.kind() != JsonKind::Number {
            return Err(BadJson);
        }
        self.raw.parse().ok().filter(|x: &f64| x.is_finite()).ok_or(BadJson)
    }

    pub fn as_bool(self) -> Result<bool, BadJson> {
        match self.raw {
            "true" => Ok(true),
            "false" => Ok(false),
            _ => Err(BadJson),
        }
    }

    /// The elements of an array.
    pub fn items(self) -> Result<Vec<Json<'a>>, BadJson> {
        let items: Vec<&'a RawValue> = serde_json::from_str(self.raw).map_err(|_| BadJson)?;
        Ok(items.into_iter().map(|item| Json { raw: item.get() }).collect())
    }

    /// An object's first value under `key`; none when it is missing or null.
    pub fn field(self, key: &str) -> Result<Option<Json<'a>>, BadJson> {
        let value = serde_json::Deserializer::from_str(self.raw).deserialize_map(FirstOf(key)).map_err(|_| BadJson)?;
        Ok(value.map(|v| Json { raw: v.get() }).filter(|v| v.kind() != JsonKind::Null))
    }

    /// A string field, or "" when it is missing or null.
    pub fn str_field(self, key: &str) -> Result<String, BadJson> {
        self.field(key)?.map_or(Ok(String::new()), Json::as_str)
    }

    /// A boolean field, or false when it is missing or null.
    pub fn bool_field(self, key: &str) -> Result<bool, BadJson> {
        self.field(key)?.map_or(Ok(false), Json::as_bool)
    }

    /// A number field, or `fallback` when it is missing or null.
    pub fn f64_field(self, key: &str, fallback: f64) -> Result<f64, BadJson> {
        self.field(key)?.map_or(Ok(fallback), Json::as_f64)
    }
}

/// Reads an object for the first value under a key.
struct FirstOf<'k>(&'k str);

impl<'de> Visitor<'de> for FirstOf<'_> {
    type Value = Option<&'de RawValue>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        #[derive(Deserialize)]
        struct Key<'a>(#[serde(borrow)] Cow<'a, str>);

        let mut found = None;
        while let Some(Key(key)) = map.next_key()? {
            if found.is_none() && key == self.0 {
                found = Some(map.next_value()?);
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(found)
    }
}

/// A string literal with half a surrogate pair in it, as JSON.stringify writes one: each becomes U+FFFD.
fn unpaired_surrogates(raw: &str) -> Result<String, BadJson> {
    // The lenient reading below also takes raw control characters, which are no JSON.
    if raw.bytes().any(|b| b < 0x20) {
        return Err(BadJson);
    }
    struct Bytes(Vec<u8>);
    impl<'de> Deserialize<'de> for Bytes {
        fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
            struct Any;
            impl Visitor<'_> for Any {
                type Value = Bytes;
                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("a string")
                }
                fn visit_bytes<E>(self, bytes: &[u8]) -> Result<Bytes, E> {
                    Ok(Bytes(bytes.to_vec()))
                }
            }
            d.deserialize_bytes(Any)
        }
    }
    let Bytes(bytes) = serde_json::from_str(raw).map_err(|_| BadJson)?;
    // serde_json writes the half as the three bytes UTF-8 would have for it: ED A0..BF xx.
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == 0xED && bytes.get(at + 1).is_some_and(|b| *b >= 0xA0) {
            out.extend_from_slice("\u{FFFD}".as_bytes());
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).map_err(|_| BadJson)
}

/// A string field of a JSON object, or "".
pub fn json_field_str(json: &str, key: &str) -> String {
    Json::parse(json).and_then(|v| v.str_field(key)).unwrap_or_default()
}

/// A JSON string's value, or "" for anything else.
pub fn json_string(json: &str) -> String {
    Json::parse(json).and_then(Json::as_str).unwrap_or_default()
}

pub fn json_field_bool(json: &str, key: &str) -> bool {
    Json::parse(json).and_then(|v| v.bool_field(key)).unwrap_or(false)
}

pub fn json_field_f64(json: &str, key: &str, fallback: f64) -> f64 {
    Json::parse(json).and_then(|v| v.f64_field(key, fallback)).unwrap_or(fallback)
}

/// A call the engine made that the runtime cannot read.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum BadCall {
    #[error("not a call: {0}")]
    NotACall(String),
    #[error("no op in {0}")]
    NoOp(String),
    #[error("{op}: argument {index} is {problem}")]
    Argument { op: String, index: usize, problem: &'static str },
}

/// A call of the engine, `{"op":..,"args":[..]}`; the arguments stay JSON until the op reads them.
#[derive(Clone, Debug)]
pub struct CallMsg<'a> {
    pub op: String,
    pub args: Vec<Json<'a>>,
}

pub fn parse_call(json: &str) -> Result<CallMsg<'_>, BadCall> {
    let msg = split_call(json).map_err(|_| BadCall::NotACall(json.to_owned()))?;
    if msg.op.is_empty() {
        return Err(BadCall::NoOp(json.to_owned()));
    }
    Ok(msg)
}

fn split_call(json: &str) -> Result<CallMsg<'_>, BadJson> {
    let call = Json::parse(json)?;
    let op = call.field("op")?.ok_or(BadJson)?.as_str()?;
    let args = call.field("args")?.map_or(Ok(Vec::new()), Json::items)?;
    Ok(CallMsg { op, args })
}

impl<'a> CallMsg<'a> {
    /// The raw JSON of argument `i`, or `null`.
    pub fn raw(&self, i: usize) -> &'a str {
        self.args.get(i).map_or("null", |arg| arg.raw())
    }

    fn arg<T>(&self, i: usize, read: fn(Json<'a>) -> Result<T, BadJson>, not: &'static str) -> Result<T, BadCall> {
        let arg = self.args.get(i).ok_or_else(|| self.bad(i, "missing"))?;
        read(*arg).map_err(|_| self.bad(i, not))
    }

    fn bad(&self, index: usize, problem: &'static str) -> BadCall {
        BadCall::Argument { op: self.op.clone(), index, problem }
    }

    pub fn str_arg(&self, i: usize) -> Result<String, BadCall> {
        self.arg(i, Json::as_str, "not a string")
    }

    /// A string argument that may be null.
    pub fn opt_str_arg(&self, i: usize) -> Option<String> {
        self.args.get(i)?.as_str().ok()
    }

    pub fn num_arg(&self, i: usize) -> Result<f64, BadCall> {
        self.arg(i, Json::as_f64, "not a number")
    }

    /// A number that is not negative, without its fraction.
    pub fn u64_arg(&self, i: usize) -> Result<u64, BadCall> {
        let x = self.num_arg(i)?;
        if x < 0.0 { Err(self.bad(i, "negative")) } else { Ok(x as u64) }
    }

    pub fn bool_arg(&self, i: usize) -> Result<bool, BadCall> {
        self.arg(i, Json::as_bool, "not a boolean")
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    #[test]
    fn a_calls_op_and_arguments() {
        let m = parse_call(r#"{"op":"fs.watchFile","args":[3,"/a b\"c",100,null,{"x":[1]}]}"#).unwrap();
        assert_eq!(m.op, "fs.watchFile");
        assert_eq!(m.u64_arg(0), Ok(3));
        assert_eq!(m.str_arg(1).unwrap(), "/a b\"c");
        assert_eq!(m.num_arg(2), Ok(100.0));
        assert_eq!(m.opt_str_arg(3), None);
        assert_eq!(m.raw(4), r#"{"x":[1]}"#);
        assert_eq!(m.raw(9), "null");
    }

    #[test]
    fn strings_as_json() {
        assert_eq!(jstr("a\"b\n"), r#""a\"b\n""#);
        assert_eq!(jstrs(&["x", "y"]), r#"["x","y"]"#);
        assert_eq!(jstrs::<&str>(&[]), "[]");
        assert_eq!(jstr("\u{0}\u{8}\u{b}\u{c}\u{1f}\u{7f}\u{2028}"), "\"\\u0000\\b\\u000b\\f\\u001f\u{7f}\u{2028}\"");
        assert_eq!(jnum(5.0), "5.0");
        assert_eq!(jnum(f64::NAN), "0");
    }

    #[test]
    fn what_is_wrong_with_a_call() {
        let why = |json: &str| parse_call(json).unwrap_err().to_string();
        assert_eq!(why("[]"), "not a call: []");
        assert_eq!(why(r#"{"args":[]}"#), r#"not a call: {"args":[]}"#);
        assert_eq!(why(r#"{"op":""}"#), r#"no op in {"op":""}"#);

        let m = parse_call(r#"{"op":"o","args":[-1,"x"]}"#).unwrap();
        assert_eq!(m.u64_arg(0).unwrap_err().to_string(), "o: argument 0 is negative");
        assert_eq!(m.num_arg(1).unwrap_err().to_string(), "o: argument 1 is not a number");
        assert_eq!(m.str_arg(0).unwrap_err().to_string(), "o: argument 0 is not a string");
        assert_eq!(m.bool_arg(0).unwrap_err().to_string(), "o: argument 0 is not a boolean");
        assert_eq!(m.str_arg(2).unwrap_err().to_string(), "o: argument 2 is missing");
    }

    // What std.json.Cursor of the Blood build answered for the same texts.
    #[test]
    fn fields_as_blood_read_them() {
        let object = r#"{"a":[1,{"k":2}],"k":"z","k":"y","n":1.5e2,"no":null,"t":true}"#;
        assert_eq!(json_field_str(object, "k"), "z");
        assert_eq!(json_field_f64(object, "n", 7.0), 150.0);
        assert_eq!(json_field_f64(object, "no", 7.0), 7.0);
        assert_eq!(json_field_f64(object, "gone", 7.0), 7.0);
        assert_eq!(json_field_f64(object, "k", 7.0), 7.0);
        assert!(json_field_bool(object, "t"));
        assert_eq!(json_field_str("[]", "k"), "");
        assert_eq!(json_field_str(r#"{"k":"a"} x"#, "k"), "a");
        assert_eq!(json_string(r#" "\u00e9\ud83d\ude00" "#), "é😀");
        assert_eq!(json_string(r#""a\ud83db""#), "a\u{FFFD}b");
        assert_eq!(json_string("\"a\nb\""), "");
        assert_eq!(json_string("null"), "");
        assert_eq!(Json::parse("1e400").unwrap().as_f64(), Err(BadJson));
    }

    proptest! {
        #[test]
        fn a_string_survives_the_way_there_and_back(s in any::<String>()) {
            prop_assert_eq!(json_string(&jstr(&s)), s);
        }

        #[test]
        fn a_float_survives_the_way_there_and_back(x in proptest::num::f64::NORMAL) {
            prop_assert_eq!(Json::parse(&jnum(x)).unwrap().as_f64(), Ok(x));
        }
    }
}
