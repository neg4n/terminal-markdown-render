//! `Plat` against the real system: files, the errors' numbers, sockets, shared memory and row hashes. On the main
//! thread, so no libtest.

use tmdr_core::sys::{Errno, Fd, Plat, Token, Web, WebEvent};
use tmdr_sys::{LivePlat, LiveWeb, MainThread, note_panics};

fn main() {
    let main = MainThread::new().expect("the main thread");
    if let Some(how) = std::env::args().skip_while(|arg| arg != "crash").nth(1) {
        return crash(&LivePlat::new(main), &how);
    }
    assert!(std::thread::spawn(|| MainThread::new().is_none()).join().unwrap());
    let plat = LivePlat::new(main);
    let web = LiveWeb::new(main);
    let tmp = std::env::temp_dir();
    let dir = plat.mkdtemp(&format!("{}/tmdr-sys-", tmp.display())).unwrap();
    files(&plat, &dir);
    macos_numbers(&plat, &dir);
    sockets(&plat, &dir);
    row_hashes(&plat);
    shared_memory(&plat);
    watches(&plat, &web, &dir);
    crashes();
    plat.rmdir(&dir).unwrap();
    println!("system: ok");
}

fn files(plat: &LivePlat, dir: &str) {
    let file = format!("{dir}/żółw.md");
    plat.write_path(&file, b"hello").unwrap();
    let stat = plat.stat(&file, true).unwrap();
    assert_eq!((stat.size, stat.mode & 0o170_000), (5, 0o100_000));
    let real = std::fs::metadata(&file).unwrap();
    use std::os::unix::fs::MetadataExt as _;
    assert_eq!((stat.ino, stat.uid, stat.nlink), (real.ino(), real.uid(), 1));
    assert!((stat.mtime_ms - (real.mtime() as f64 * 1e3 + real.mtime_nsec() as f64 / 1e6)).abs() < 0.01);
    assert_eq!(plat.readdir(dir).unwrap(), ["żółw.md"]);
    assert!(plat.realpath(&file).unwrap().ends_with("żółw.md"));
    assert!(!plat.executable(&file));
    assert!(plat.executable("/bin/sh"));
    plat.unlink(&file).unwrap();
    assert_eq!(plat.stat(&file, true), Err(Errno(2)));
    assert_eq!(plat.readdir(&file), Err(Errno(2)));

    // A list of names longer than the first buffer.
    let many = format!("{dir}/many");
    plat.mkdir_all(&many, 0o700).unwrap();
    let names: Vec<String> = (0..700).map(|i| format!("{i:0>200}")).collect();
    for name in &names {
        plat.write_path(&format!("{many}/{name}"), b"").unwrap();
    }
    let mut found = plat.readdir(&many).unwrap();
    found.sort();
    assert_eq!(found, names);
    for name in &names {
        plat.unlink(&format!("{many}/{name}")).unwrap();
    }
    plat.rmdir(&many).unwrap();

    let temp = plat.temp_put(b"pixels").unwrap();
    assert_eq!(std::fs::read(&temp).unwrap(), b"pixels");
    plat.unlink(&temp).unwrap();
}

/// Errors that have another number on Linux come in macOS's.
fn macos_numbers(plat: &LivePlat, dir: &str) {
    let sub = format!("{dir}/full");
    let link = format!("{sub}/loop");
    plat.mkdir_all(&sub, 0o700).unwrap();
    std::os::unix::fs::symlink("loop", &link).unwrap();
    assert_eq!(plat.stat(&link, true), Err(Errno(62)));
    assert_eq!(plat.rmdir(&sub), Err(Errno(66)));
    assert_eq!(plat.stat(&format!("{dir}/{}", "n".repeat(300)), true), Err(Errno(63)));
    plat.unlink(&link).unwrap();
    plat.rmdir(&sub).unwrap();

    let path = format!("{dir}/gone");
    let listener = plat.unix_listen(&path).unwrap();
    assert_eq!(plat.unix_listen(&path), Err(Errno(48)));
    plat.close(listener);
    assert_eq!(plat.unix_connect(&path), Err(Errno(61)));
    plat.unlink(&path).unwrap();
}

fn sockets(plat: &LivePlat, dir: &str) {
    let path = format!("{dir}/s");
    let listener = plat.unix_listen(&path).unwrap();
    let client = plat.unix_connect(&path).unwrap();
    let served = plat.unix_accept(listener).unwrap();
    let mut buf = [0; 16];
    assert_eq!(plat.read(served, &mut buf), Err(Errno::EAGAIN));
    plat.write_all(client, b"line\n").unwrap();
    assert_eq!(plat.read(served, &mut buf), Ok(5));
    assert_eq!(&buf[..5], b"line\n");
    plat.close(client);
    assert_eq!(plat.read(served, &mut buf), Ok(0));
    plat.close(served);
    plat.close(listener);
    plat.unlink(&path).unwrap();
    assert!(!plat.isatty(listener));
    assert_eq!(plat.read(Fd(-1), &mut buf), Err(Errno(9)));
}

fn row_hashes(plat: &LivePlat) {
    // Three rows of four pixels; the last differs from the first in its second pixel only, and the third is cut off.
    let mut rgba = vec![7; 3 * 16];
    rgba[16 + 4] = 8;
    let (mut all, mut masked) = ([0; 3], [0; 3]);
    plat.row_hashes_split(&rgba[..40], 4, 1, 2, &mut all, &mut masked);
    assert_ne!(all[0], all[1]);
    assert_eq!(masked[0], masked[1]);
    assert_eq!((all[2], masked[2]), (0, 0));
    let mut plain = [0; 3];
    plat.row_hashes(&rgba, 4, &mut plain);
    assert_eq!(plain[0], plain[2]);
    assert_ne!(plain[0], plain[1]);
}

fn shared_memory(plat: &LivePlat) {
    let name = format!("/tmdr-sys-{}", plat.pid());
    plat.shm_put(&name, b"pixels").unwrap();
    plat.shm_unlink(&name).unwrap();
    assert_eq!(plat.shm_unlink(&name), Err(Errno(2)));
}

/// The events of a watched descriptor, path and signal come through the web backend's queue.
fn watches(plat: &LivePlat, web: &LiveWeb, dir: &str) {
    web.start().unwrap();
    let file = format!("{dir}/watched");
    plat.write_path(&file, b"a").unwrap();
    plat.watch_path(&file, Token(70)).unwrap();
    plat.watch_signal(tmdr_core::sys::plat::SIGWINCH).unwrap();
    let path = format!("{dir}/w");
    let listener = plat.unix_listen(&path).unwrap();
    web.watch_fd(listener, Token(71));
    let client = plat.unix_connect(&path).unwrap();
    plat.write_path(&file, b"b").unwrap();
    let pid = plat.pid().to_string();
    assert!(std::process::Command::new("kill").args(["-WINCH", &pid]).status().unwrap().success());

    let mut wanted = vec![
        WebEvent::PathChanged { token: Token(70) },
        WebEvent::FdReady { token: Token(71) },
        WebEvent::Signal { token: Token(28) },
    ];
    let end = web.now_ms() + 5000.0;
    while !wanted.is_empty() && web.now_ms() < end {
        web.wait(100);
        while let Some(event) = web.next_event() {
            wanted.retain(|w| *w != event);
        }
    }
    assert_eq!(wanted, []);
    web.unwatch_fd(listener);
    plat.unwatch_path(Token(70));
    plat.close(client);
    plat.close(listener);
    plat.unlink(&path).unwrap();
    plat.unlink(&file).unwrap();
}

/// However this program ends, the terminal gets its reset, and a panic's message after it.
fn crashes() {
    for how in ["panic", "overflow", "overflow in a thread", "abort"] {
        let me = std::env::current_exe().unwrap();
        let out = std::process::Command::new(me).args(["crash", how]).output().unwrap();
        let shown = String::from_utf8_lossy(&out.stdout);
        assert!(!out.status.success(), "{how}");
        assert!(shown.starts_with("<reset>"), "{how}: {shown:?}");
        assert_eq!(shown.contains("boom"), how == "panic", "{how}: {shown:?}");
        assert_eq!(shown.matches('\n').count(), shown.matches("\r\n").count(), "{how}: {shown:?}");
    }
}

/// Ends this program as `how` says, with stdout in the terminal's place.
fn crash(plat: &LivePlat, how: &str) {
    #[expect(unconditional_recursion, reason = "that is the crash")]
    fn deep(n: u64) -> u64 {
        let page = std::hint::black_box([n; 512]);
        deep(n + 1) + page[(n % 512) as usize]
    }
    note_panics();
    plat.crash_reset(Fd(1), "<reset>");
    match how {
        // The release profile aborts on a panic; a test unwinds.
        "panic" => std::panic::catch_unwind(|| panic!("boom")).unwrap_or_else(|_| std::process::abort()),
        "overflow" => println!("{}", deep(1)),
        "overflow in a thread" => println!("{:?}", std::thread::spawn(|| deep(1)).join()),
        _ => std::process::abort(),
    }
}
