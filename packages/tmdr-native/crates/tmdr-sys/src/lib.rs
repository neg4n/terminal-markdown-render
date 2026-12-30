//! tmdr's native modules (shim/) behind safe Rust: the live `Web`, `Plat`, `Process`, `Env` and `Stdio` of
//! tmdr-core. The only crate with unsafe code.

pub mod env;
mod ffi;
mod main_thread;
pub mod plat;
pub mod process;
pub mod web;

pub use env::{LiveEnv, LiveStdio};
pub use main_thread::MainThread;
pub use plat::{LivePlat, note_panics};
pub use process::LiveProcess;
pub use web::LiveWeb;
