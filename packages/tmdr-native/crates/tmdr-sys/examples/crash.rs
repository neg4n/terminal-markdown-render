//! Review: the terminal's state after each way to die. `crash <how>` on a tty.
use tmdr_core::sys::Plat;
use tmdr_sys::{LivePlat, MainThread};

#[allow(unconditional_recursion)]
fn deep(n: u64) -> u64 {
    let pad = std::hint::black_box([n; 64]);
    deep(n + 1) + pad[(n % 64) as usize]
}

fn main() {
    let plat = LivePlat::new(MainThread::new().unwrap());
    let fd = plat.tty_open().unwrap();
    plat.tty_raw(fd).unwrap();
    plat.write_all(fd, b"\x1b[?1049h<alt>").unwrap();
    plat.crash_reset(fd, "\x1b[?1049l<reset>");
    match std::env::args().nth(1).as_deref() {
        Some("panic") => panic!("boom"),
        Some("thread") => {
            let _ = std::thread::spawn(|| panic!("boom")).join();
        }
        Some("overflow") => println!("{}", deep(1)),
        Some("thread-overflow") => {
            let _ = std::thread::spawn(|| deep(1)).join();
        }
        Some("abort") => std::process::abort(),
        // SAFETY: none; this is the crash.
        Some("segv") => unsafe { std::ptr::null_mut::<u8>().add(8).write_volatile(1) },
        _ => {}
    }
}
