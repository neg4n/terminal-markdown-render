//! Proof that code runs on the main thread, which AppKit, WebKit and the shims' plain static state want.

use std::marker::PhantomData;

/// Exists only on the main thread: it is made there and cannot leave it.
#[derive(Clone, Copy, Debug)]
pub struct MainThread(PhantomData<*const ()>);

impl MainThread {
    /// None on any other thread.
    pub fn new() -> Option<MainThread> {
        is_main().then_some(MainThread(PhantomData))
    }
}

#[cfg(target_os = "macos")]
fn is_main() -> bool {
    unsafe extern "C" {
        // SAFETY: <pthread.h> declares it so; it takes nothing and only reads the calling thread's state.
        safe fn pthread_main_np() -> i32;
    }
    pthread_main_np() != 0
}

#[cfg(target_os = "linux")]
fn is_main() -> bool {
    unsafe extern "C" {
        // SAFETY: <unistd.h> declares it so; it takes nothing and cannot fail.
        safe fn gettid() -> i32;
    }
    // The first thread of a process has the process's id.
    gettid().cast_unsigned() == std::process::id()
}
