# The port to Rust

Temporary: this file goes when the last `.blood` file does. The Blood program stays the reference until then. Its
source, its build and `blood test` stay as they are; a change to it needs the same change here.

The port is 1:1. Messages, exit codes, terminal bytes, debug output and the order of calls into the web engine and the
system stay the same. A bug found on the way is ported and listed at the end of this file, not fixed.

## Build and check

    node scripts/build-native.mjs        # in the root, once: writes gen/, which the binary embeds
    cd packages/tmdr-native
    cargo fmt --check
    cargo clippy --all-targets -- -D warnings
    cargo test

`cargo test` opens WebKit views without a window (`crates/tmdr-sys/tests/smoke.rs`). After a change to `shim/web.h` or
`shim/plat.h`, `TMDR_BLESS=1 cargo test -p tmdr-sys --test bindings` writes `src/bindings.rs` anew; it needs libclang,
the build does not.

## Crates

- `tmdr-core`: all logic. No unsafe code, and it never links the shims. What it needs from outside are the traits in
  `src/sys/`: `Web`, `Plat`, `Assets`, `Env`, `Process` and `Stdio`.
- `tmdr-sys`: compiles `shim/` and implements the traits on it. The only crate with unsafe code.
- `tmdr`: the binary. It embeds the files of `gen/` and hands the live system to `tmdr_core::commands::main`.

No other dependency than those in `Cargo.toml` without asking first.

## Conventions

- **The system.** `Sys<'a>` is a `Copy` struct of trait references. `App` holds one: Blood's `Web.close(view)` is
  `self.sys.web.close(view)`. Other functions take only the traits they use, such as `plat: &dyn Plat`. The traits take
  `&self`, so a simulated one keeps its state in a `RefCell`.
- **Events.** `Web::next_event` gives a parsed `WebEvent`. There is no scratch buffer to pass around.
- **Names** are Blood's, so that the two can be compared. Enums replace its number constants, and `ViewId`, `CallId`,
  `RequestId`, `ImageId` and the like its plain numbers. Where Blood uses 0, -1, NaN or `""` for "none", the type is an
  `Option`.
- **Errors** are types whose `Display` is the exact message. Compare it with the Blood text character by character.
- **Floats** in text go through `text::float`, never `{}`: Blood writes `1.0`, and Rust's `{}` writes `1`.
- **Whitespace.** `text::trim`, `text::words` and `text::lines` are Blood's `std.text` functions. Rust's `trim` also
  takes Unicode spaces and the vertical tab.
- **Cuts.** Where Blood slices a string at a byte (`s[0..200]`), use `text::head`: Rust and Blood both stop the program
  inside a character.
- **Numbers.** `as` casts as Blood does: a float saturates, an integer wraps. Arithmetic that overflows stops the
  program in both (`overflow-checks` is on in the release profile). Blood's `f64.min` and `max` are Rust's.
- **Maps.** Blood's `Map` keeps the order of insertion. Here they are `BTreeMap`s in the order of the ids, which only
  grow. Check each loop over one for whether the order can be seen.
- **Pixels** stay in the buffer they were read into. Pass slices.
- **Tests** sit at the bottom of their module, named after the Blood test, with the same cases.

## Modules

| Blood file          | Rust module (`crates/tmdr-core/src/` unless said) | Status     | Package | Blood tests to port |
| ------------------- | ------------------------------------------------- | ---------- | ------- | ------------------- |
| `json.blood`        | `engine/json.rs`                                  | ported     |         | done, 2             |
| `cli.blood`         | `cli.rs`                                          | ported     |         | done, 2             |
| `keys.blood`        | `term/keys.rs`                                    | ported     |         | done, 2             |
| `web.blood`         | `sys/web.rs`, `tmdr-sys/src/web.rs`               | ported     |         | none                |
| `plat.blood`        | `sys/plat.rs`, `tmdr-sys/src/plat.rs`             | ported     |         | none                |
| `shim/assets.c`     | `tmdr/src/assets.rs`                              | ported     |         | none                |
| `input.blood`       | `term/input.rs`                                   | ported     |         | done, 7             |
| `term.blood`        | `term/session.rs`                                 | ported     |         | done, 2             |
| `tells.blood`       | `engine/tells.rs`                                 | ported     |         | done, 2             |
| `bridge.blood`      | `engine/bridge.rs`                                | ported     |         | done, 1             |
| `hostfs.blood`      | `hostfs.rs`                                       | ported     |         | done, 1             |
| `syncsock.blood`    | `syncsock.rs`                                     | ported     |         | none                |
| `bands.blood`       | `frames/bands.rs`                                 | ported     |         | done, 11            |
| `present.blood`     | `frames/present.rs`                               | ported     |         | done, 2             |
| `frames.blood`      | `frames/frame.rs`                                 | ported     |         | through the simulator |
| `ahead.blood`       | `frames/ahead.rs`                                 | ported     |         | through the simulator |
| `screen.blood`      | `screen.rs`                                       | ported     |         | through the simulator |
| `sim_tests.blood`   | `sim_tests.rs`                                    | ported     |         | done, 14            |
| `split.blood`       | `split/mod.rs`                                    | ported     |         | done, 4             |
| `split_cli.blood`   | `split/cli.rs`                                    | ported     |         | none                |
| `split_script.blood`| `split/script.rs`                                 | ported     |         | done, 4             |
| `app.blood`         | `app.rs`                                          | ported     |         | done, 1             |
| `loop.blood`        | `run_loop.rs`                                     | ported     |         | through the simulator |
| `main.blood`        | `commands.rs`, `tmdr/src/main.rs`                 | ported     |         | none                |
| `smoke.blood`       | `smoke.rs`                                        | ported     |         | none                |
| `selftest.blood`    | `engine/selftest.rs`                              | ported     |         | done, 1             |

All 56 Blood tests are ported.

## Comparing the two programs

The Rust binary answers as Blood's does for `--help`, `--skill`, `--asset`, every error of the command line,
`--dump-html`, `--bridge-selftest` and `--smoke`, and passes the same tests of `test/native`
(`TMDR_BIN=packages/tmdr-native/target/release/tmdr pnpm test:native`). In one session of scrolling, hovering, resizing
and selecting, both write the same bytes and end on the same frames, with three things left out:

- ids of images, names of temporary files, and times.
- The compressed form of the pixels. The two compress differently, so data near 4096 bytes can go out in one chunk from
  one program and in several (`m=`) from the other. The pixels are the same.
- Whether the colours of a code block are in the first frame. The engine waits 30 ms for them (src/page-renders.ts), so
  in both programs they come one frame later when the machine is busy.

## What is left

- Set `MACOSX_DEPLOYMENT_TARGET=15.0` for the release build. Without it `cc` compiles the shims for the SDK's version,
  and `rustc` links for macOS 11. The Blood binary says 15.0.
- Build releases in CI, not on a developer's machine: panic messages carry the paths of the Rust toolchain.
- Licenses of the crates in `THIRD-PARTY-NOTICES.md` (cargo-about), and a check of licenses and advisories (cargo-deny).
- Linux: `tmdr-sys` has the flags and libraries of `package.blood`, but nobody has compiled it there yet.

Last, remove the `.blood` files, `package.blood`, `shim/assets.c`, `gen/assets-stamp.h` and this file, and update
README.md, DESIGN.md and AGENTS.md.

## Differences from Blood on purpose

- A JSON text that is cut off is refused as a whole. Blood's reader finds a key that comes before the cut.
- The pixels of an image are compressed by another library, so the bytes of `o=z` data differ and what they unpack to
  does not.
- When an entry left a Blood `Map`, the last one takes its place. So after an editor hung up or a watch was removed,
  Blood goes over the others in that order; Rust always goes by id.
- A panic's message comes after the crash handler gave the terminal back. Blood left the terminal in raw mode.

## Behaviour of the Blood program that looks like a bug

Ported as it is unless the last column says otherwise.

| Where | What | In Rust |
| ----- | ---- | ------- |
| `cli.blood` | A bad `--split` or `--size` value is only noticed once the file is found | the same |
| `input.blood` `decode_one` | Alt with a key that starts with ESC, as `ESC ESC [ A`, is read as ctrl+alt+`{`, `[` and `A` | the same |
| `input.blood` `decode_one` | Alt+`[`, `]`, `_`, `P` or `O` from a terminal without Kitty keys waits for more even when nothing follows, and takes the next keys with it | the same |
| `input.blood` `plain_key` | A UTF-8 character cut short takes the bytes after it along: `E2 82 41` is one key that types U+FFFD and `A` | the same |
| `input.blood` `paste` | A paste whose end never comes holds back all later input, without a limit, and each read searches it from the start | the same |
| `input.blood` `kitty_code` | Of the keypad's keys only 0 and enter are translated | the same |
| `bridge.blood` `answer_call` | `page.eval` and `worker.eval` without a script fail but leave an entry in `awaiting` | the same |
| `bridge.blood` `answer_call` | `page.load` without a URL fails but holds the frames | the same |
| `syncsock.blood` `read_client` | A line over 64 KiB passes if its end came in the same turn; src/json-lines.ts cuts such a client off | the same |
| `split.blood` `split_rex`, `split_wezterm` | A list of panes that is not JSON reads as "could not work out which rex pane this is"; pixel gives JSON.parse's message | the same |
| `split.blood` `js_number` | A whole number from 2^63 up to 1e21 reads as 9223372036854775807 | the same |
| `split_cli.blood` `cmux_ids`, `split_cmux` | An id that is the text `"0"`, `"false"` or `"NaN"` counts as missing | the same |
| `split_script.blood` `ghostty_current` | When the script fails after this pane was marked, the pane keeps the marker as its directory and the folder stays; pixel puts both right | the same |
| `frames.blood` `diff_frame` | The `frame` line of the performance log says `uploads=1` also when no rows went up | the same |
| `frames.blood` `scroll_frame` | A scroll that needs too many bands drops its new image from the model, and leaves the copy of its pixels that `TMDR_VERIFY_BANDS` and `TMDR_DEBUG_FRAMES` keep | the same |
| `app.blood` `evaluated` | A worker whose script fails gets two answers to its `worker.open`: the failure, and "the worker closed". The shim drops the second | the same |
| `app.blood` `evaluated` | An answer to a worker's script goes by the worker's id. When the engine closed that worker and opened another with its id, the answer marks the new one as ready, or closes it | the same |
| `app.blood` `App.restart_engine` | The editors' socket stays open and the workers live on when the engine's process ends, so the new engine's `sync.listen` fails with EEXIST | the same |
| `selftest.blood` | `--bridge-selftest` on a file that does not exist makes a folder of that name | the same |
| `main.blood` `--asset` | A number that cannot be read prints asset 0, engine.js | the same |
