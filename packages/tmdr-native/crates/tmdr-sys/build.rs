//! Compiles shim/ and links what it needs, as package.blood does.

use std::path::Path;

/// Folders of pkg-config's `wpe-webkit-2.0`: Arch's, then Debian's.
const LINUX_INCLUDES: [&str; 7] = [
    "/usr/include/wpe-webkit-2.0",
    "/usr/include/wpe-webkit-2.0/wpe-platform",
    "/usr/include/wpe-1.0",
    "/usr/include/libsoup-3.0",
    "/usr/include/glib-2.0",
    "/usr/lib/glib-2.0/include",
    "/usr/lib/x86_64-linux-gnu/glib-2.0/include",
];
const LINUX_LIBS: [&str; 5] = ["WPEWebKit-2.0", "soup-3.0", "gio-2.0", "gobject-2.0", "glib-2.0"];
const MACOS_FRAMEWORKS: [&str; 5] = ["AppKit", "WebKit", "CoreGraphics", "UniformTypeIdentifiers", "Accelerate"];

fn main() {
    let shim = Path::new("../../shim");
    println!("cargo::rerun-if-changed={}", shim.display());

    let mut build = cc::Build::new();
    // The flags of package.blood; cc's own warnings add -Wextra.
    build.include(shim).warnings(false).flag("-Wall");
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let own: &[&str] = match os.as_str() {
        "macos" => {
            build.flag("-fobjc-arc");
            &["macos/wk.m", "macos/mac.m"]
        }
        "linux" => {
            build.flag("-pthread").includes(LINUX_INCLUDES);
            &["linux/wpe.c", "linux/linux.c"]
        }
        other => panic!("tmdr has no shim for {other}"),
    };
    for file in own.iter().chain(&["posix.c", "events.c", "frame.c"]) {
        build.file(shim.join(file));
    }
    build.compile("tmdr_shim");

    if os == "macos" {
        for name in MACOS_FRAMEWORKS {
            println!("cargo::rustc-link-lib=framework={name}");
        }
    } else {
        for name in LINUX_LIBS {
            println!("cargo::rustc-link-lib={name}");
        }
        println!("cargo::rustc-link-arg=-pthread");
    }
}
