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
- **Unfinished modules** hold signatures with `todo!("<file>.blood <name>")` bodies, and an
  `#![expect(..., reason = "not ported yet")]` line at the top. The line fails the build once it is no longer needed;
  remove it then. Add private functions as you need. When a public signature must change, change it, say so in the
  commit, and check who else uses it.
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
| `bands.blood`       | `frames/bands.rs`                                 | signatures | B       | 11                  |
| `present.blood`     | `frames/present.rs`                               | signatures | B       | 2                   |
| `frames.blood`      | `frames/frame.rs`                                 | signatures | B       | through the simulator |
| `ahead.blood`       | `frames/ahead.rs`                                 | signatures | B       | through the simulator |
| `screen.blood`      | `screen.rs`                                       | signatures | B       | through the simulator |
| `sim_tests.blood`   | `sim_tests.rs`                                    | empty      | B       | 14                  |
| `split.blood`       | `split/mod.rs`                                    | ported     |         | done, 4             |
| `split_cli.blood`   | `split/cli.rs`                                    | ported     |         | none                |
| `split_script.blood`| `split/script.rs`                                 | ported     |         | done, 4             |
| `app.blood`         | `app.rs`                                          | signatures | D       | 1                   |
| `loop.blood`        | `run_loop.rs`                                     | signatures | D       | through the simulator |
| `main.blood`        | `commands.rs`, `tmdr/src/main.rs`                 | signatures | D       | none                |
| `smoke.blood`       | `smoke.rs`                                        | signatures | D       | none                |
| `selftest.blood`    | `engine/selftest.rs`                              | signatures | D       | 1                   |

That makes the 55 Blood tests: 8 are ported, 47 are left.

## Work packages

A, B and C touch no common file and can go at the same time. D follows them.

### A: the terminal's input, the bridge and the files

`term/input.rs`, `term/session.rs`, `engine/tells.rs`, `engine/bridge.rs`, `hostfs.rs`, `syncsock.rs`. Start with
`tells` and `input`, which nothing else blocks; `bridge` calls `App` methods that stay `todo!()` until D.

Besides the Blood tests, add property tests (proptest) where Blood has only examples: input cut in two at any byte
decodes to the same as in one read, and `decode_input` never stops the program for any bytes.

`Watches` and `SyncSocket` have no tests in Blood. `tmdr-sys/tests/system.rs` shows how to run against the real
`LivePlat`; a small fake `Plat` in the module's tests is enough for the framing and the limits.

### B: frames and the screen

`frames/bands.rs`, `frames/present.rs`, `frames/frame.rs`, `frames/ahead.rs`, `screen.rs`, `sim_tests.rs`. DESIGN.md
section 6 explains the model; 6.6 is about animated images (`Film`, `plan_film`, `film_waits`, `film_reserve`).

1. `bands` first. It is plain data, and its 11 tests need nothing else.
2. `present`, then `frame`, `ahead` and `screen`.
3. The simulator: a page and a terminal of plain data behind `Web` and `Plat`, each with its state in a `RefCell`, on a
   clock that moves only when the runtime sleeps or waits. It needs `App`, `run_loop` and package A to run, so mark
   its tests `#[ignore = "needs app and run_loop"]` until D. Blood's helpers `Clip`, `play_with` and `idle` belong to
   the animated image tests.
4. The seeded test ("whatever is done, and however slow the page is, every frame is one piece of the page") becomes a
   proptest over the seed, or better over the list of steps, so that a failure shrinks. It also varies the animated
   image. Keep it at Blood's number of cases by default.

Two frames for the same state must be byte for byte Blood's. The bytes of a `Presenter` frame are the easiest place to
compare the two programs.

### C: panes

`split/mod.rs`, `split/cli.rs`, `split/script.rs`. Independent of everything but `sys`.

`Process::run` gives `ErrorKind::TimedOut` when the time is up. `run_tool` reports that as Node does,
`Command failed: <line>`, with `timed_out` set, so that iTerm2 and Ghostty can name the missing permission. The child
stays in this process group: `kitten @` without a socket talks to kitty over /dev/tty.

The terminals' command lines have no tests in Blood. `split/fake.rs` has programs that answer from a script, and the
tests compare the calls with all their arguments. The split tests in `test/native` drive the real binary, so they wait
for D, as does the tmux message in `main.blood`, which asks `graphics_unchecked` first.

### D: the program

After A, B and C: `app.rs`, `run_loop.rs`, `commands.rs`, `smoke.rs`, `engine/selftest.rs`; the simulator's tests stop
being ignored. Then compare the two binaries: `--help`, `--skill`, every error of the command line, `--dump-html` on
the fixtures, `--bridge-selftest`, `--smoke`, and the end-to-end tests in `test/native` with the Rust binary.

Then the packaging and CI:

- Set `MACOSX_DEPLOYMENT_TARGET=15.0` for the release build. Without it `cc` compiles the shims for the SDK's version,
  and `rustc` links for macOS 11. The Blood binary says 15.0.
- Build releases in CI, not on a developer's machine: panic messages carry the paths of the Rust toolchain.
- Licenses of the crates in `THIRD-PARTY-NOTICES.md` (cargo-about), and a check of licenses and advisories (cargo-deny).
- Linux: `tmdr-sys` has the flags and libraries of `package.blood`, but nobody has compiled it there yet.

Last, remove the `.blood` files, `package.blood`, `shim/assets.c`, `gen/assets-stamp.h` and this file, and update
README.md, DESIGN.md and AGENTS.md.

## Differences from Blood on purpose

- A JSON text that is cut off is refused as a whole. Blood's reader finds a key that comes before the cut.
- Where Blood stops the program because a string is cut inside a character, Rust goes on (see the next section).
- When an entry left a Blood `Map`, the last one takes its place. So after an editor hung up or a watch was removed,
  Blood goes over the others in that order; Rust always goes by id.
- A Rust panic prints its message before the crash handler gives the terminal back.

## Behaviour of the Blood program that looks like a bug

Ported as it is unless the last column says otherwise.

| Where | What | In Rust |
| ----- | ---- | ------- |
| `screen.blood` `show_title` | Copies the title one byte at a time, so a file name that is not ASCII stops the program | cannot happen: goes by character |
| `cli.blood` `parse_command_line` | `-é` stops the program instead of saying "Unknown option" | gives the message |
| `app.blood` `flush_engine`, `describe` | The debug output cuts JSON at byte 200 or 300, which stops the program inside a character | `text::head` |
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
