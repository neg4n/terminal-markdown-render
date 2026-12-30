//! src/bindings.rs is what bindgen makes of the headers. After a change to shim/web.h or shim/plat.h:
//! `TMDR_BLESS=1 cargo test -p tmdr-sys --test bindings` writes it anew.

use std::path::Path;

const COMMITTED: &str = "src/bindings.rs";

#[test]
fn the_bindings_are_the_headers() {
    let fresh = bindgen::Builder::default()
        .header_contents("shim.h", "#include \"web.h\"\n#include \"plat.h\"\n")
        .clang_arg("-I../../shim")
        .allowlist_item("(web|plat|Web|Plat|WEB|PLAT)_?.*")
        .raw_line("// Written by tests/bindings.rs from shim/web.h and shim/plat.h; do not edit.")
        .rust_target(bindgen::RustTarget::stable(85, 0).expect("a stable release"))
        .rust_edition(bindgen::RustEdition::Edition2024)
        .disable_header_comment()
        .derive_default(true)
        .formatter(bindgen::Formatter::Prettyplease)
        .generate()
        .expect("the headers parse")
        .to_string();
    if std::env::var_os("TMDR_BLESS").is_some() {
        std::fs::write(COMMITTED, &fresh).expect("the bindings are written");
    }
    let committed = std::fs::read_to_string(COMMITTED).expect("the bindings are there");
    assert!(
        committed == fresh,
        "{} is out of date: TMDR_BLESS=1 cargo test -p tmdr-sys --test bindings writes it anew",
        Path::new(COMMITTED).display()
    );
}
