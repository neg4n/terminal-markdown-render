//! shim/web.h and shim/plat.h as bindgen reads them. tests/bindings.rs writes the file anew and compares.

#![allow(non_camel_case_types, non_upper_case_globals, dead_code)]

include!("bindings.rs");
