This is a Rust workspace: the native tmdr runtime. Read DESIGN.md first, then README.md for the build, the tests and the layout.
Run `node scripts/build-native.mjs` in the root once: it writes `gen/`, which the `tmdr` crate embeds. Then, here: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
Logic goes into `crates/tmdr-core`, which has no unsafe code and reaches the system only through the traits in `src/sys/`. Unsafe code goes into `crates/tmdr-sys`, over the C in `shim/` (`web.h`, `plat.h`, one folder per system).
After a change to `web.h` or `plat.h`, run `TMDR_BLESS=1 cargo test -p tmdr-sys --test bindings`. Ask before you add a crate.
