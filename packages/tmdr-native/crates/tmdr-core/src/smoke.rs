//! `tmdr --smoke`: loads an embedded page in a page view and prints what a frame costs and whether the page thinks
//! it is visible. The check for the shim on its own, before any engine or terminal.

#![expect(unused_variables, reason = "not ported yet")]

use crate::sys::{Stdio, Web};

pub const SMOKE_HTML: &str = r##"<!doctype html><html><head><meta charset="utf-8"><title>smoke</title>
<style>body{margin:0;font:20px -apple-system;background:#fff} a{color:blue} a:hover{color:red}
#b{transition:opacity .1s linear} #b.off{opacity:0} p{height:3000px}</style></head>
<body><a id="a" href="#x">LINK</a><div id="b">box</div><p>text</p><script>window.pageScriptRan = 1</script></body></html>"##;

pub const SMOKE_SCRIPT: &str = r#"window.webkit.messageHandlers.tmdr.postMessage({ t: "ready", url: location.href });
let raf = 0; (function f() { raf++; requestAnimationFrame(f) })(); globalThis.rafCount = () => raf;
document.addEventListener("scroll", () => window.webkit.messageHandlers.tmdr.postMessage({ t: "dirt", sx: scrollX, sy: scrollY, watch: [] }), { capture: true, passive: true });"#;

pub const SMOKE_CHECK: &str = r#"(async () => { const r0 = rafCount(); await new Promise(r => setTimeout(r, 200)); b.classList.add("off"); await new Promise(r => setTimeout(r, 250)); return { visibility: document.visibilityState, hidden: document.hidden, pageScriptRan: String(window.pageScriptRan), rafIn200ms: rafCount() - r0, transitionDone: getComputedStyle(b).opacity === "0", dpr: devicePixelRatio, size: [innerWidth, innerHeight] } })()"#;

pub fn smoke(web: &dyn Web, stdio: &dyn Stdio) -> u8 {
    todo!("smoke.blood smoke")
}
