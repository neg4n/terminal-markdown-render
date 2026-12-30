//! `tmdr --smoke`: loads an embedded page in a page view and prints what a frame costs and whether the page thinks
//! it is visible. The check for the shim on its own, before any engine or terminal.

use crate::sys::{
    Eval, PointerInput, PointerKind, Rect, RequestId, Role, SnapshotFailed, Stdio, ViewId, ViewSize, Web, WebEvent,
    World,
};
use crate::text::float;

pub const SMOKE_HTML: &str = r##"<!doctype html><html><head><meta charset="utf-8"><title>smoke</title>
<style>body{margin:0;font:20px -apple-system;background:#fff} a{color:blue} a:hover{color:red}
#b{transition:opacity .1s linear} #b.off{opacity:0} p{height:3000px}</style></head>
<body><a id="a" href="#x">LINK</a><div id="b">box</div><p>text</p><script>window.pageScriptRan = 1</script></body></html>"##;

pub const SMOKE_SCRIPT: &str = r#"window.webkit.messageHandlers.tmdr.postMessage({ t: "ready", url: location.href });
let raf = 0; (function f() { raf++; requestAnimationFrame(f) })(); globalThis.rafCount = () => raf;
document.addEventListener("scroll", () => window.webkit.messageHandlers.tmdr.postMessage({ t: "dirt", sx: scrollX, sy: scrollY, watch: [] }), { capture: true, passive: true });"#;

pub const SMOKE_CHECK: &str = r#"(async () => { const r0 = rafCount(); await new Promise(r => setTimeout(r, 200)); b.classList.add("off"); await new Promise(r => setTimeout(r, 250)); return { visibility: document.visibilityState, hidden: document.hidden, pageScriptRan: String(window.pageScriptRan), rafIn200ms: rafCount() - r0, transitionDone: getComputedStyle(b).opacity === "0", dpr: devicePixelRatio, size: [innerWidth, innerHeight] } })()"#;

const HEADERS: &str = r#"{"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'","Cache-Control":"no-store"}"#;

const PX_W: u32 = 1800;

/// What the smoke test waits for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Want {
    PageSaid,
    Answer(RequestId),
    NavAsked,
}

/// Waits for the event it wants and answers what it says, serving the page to every request meanwhile.
fn smoke_wait(web: &dyn Web, want: Want, timeout_ms: f64) -> Option<String> {
    let end = web.now_ms() + timeout_ms;
    loop {
        while let Some(event) = web.next_event() {
            match event {
                WebEvent::Request { task, .. } => web.respond(task, 200, HEADERS, SMOKE_HTML),
                WebEvent::PageSaid { json, .. } if want == Want::PageSaid => return Some(json),
                WebEvent::NavAsked { nav, url, kind, .. } => {
                    web.decide(nav, true);
                    if want == Want::NavAsked {
                        return Some(format!("asked {} {url}", kind.name()));
                    }
                }
                WebEvent::Evaluated { request, ok, json } if want == Want::Answer(request) => {
                    return Some(if ok { json } else { format!("error: {json}") });
                }
                _ => {}
            }
        }
        let now = web.now_ms();
        if now >= end {
            return None;
        }
        web.wait((end - now) as u32 + 1);
    }
}

/// Evaluates `script` in the page script's world and answers what it gives.
fn ask(web: &dyn Web, view: ViewId, script: &str, request: u64, timeout_ms: f64) -> String {
    let request = RequestId(request);
    web.eval(view, World::Isolated, Eval::Answer, script, request);
    smoke_wait(web, Want::Answer(request), timeout_ms).unwrap_or_else(|| "(no answer)".to_owned())
}

pub fn smoke(web: &dyn Web, stdio: &dyn Stdio) -> u8 {
    match report(web) {
        Ok(report) => {
            stdio.print_out(&report);
            0
        }
        Err(failed) => {
            stdio.print_out(&format!("snapshot failed: {failed}\n"));
            1
        }
    }
}

fn report(web: &dyn Web) -> Result<String, SnapshotFailed> {
    let or = |said: Option<String>, none: &str| said.unwrap_or_else(|| none.to_owned());
    let t0 = web.now_ms();
    let _ = web.start();
    let view = web.open(Role::Page, ViewSize { css_w: 900, css_h: 600 }, "md", SMOKE_SCRIPT);
    web.load_url(view, "md://local/smoke.md");
    let said = or(smoke_wait(web, Want::PageSaid, 10000.0), "(no ready message)");
    let t_ready = float(web.now_ms() - t0);
    let checked = ask(web, view, SMOKE_CHECK, 7, 10000.0);
    let mut rgba = vec![0; PX_W as usize * 1400 * 4];
    let (mut times, mut dims) = (String::new(), String::new());
    for _ in 0..5 {
        let info = web.snapshot(view, Rect::WHOLE, PX_W, &mut rgba)?;
        times.push_str(&format!(" {}", float(info.ms)));
        dims = format!("{}x{} px (backing {})", info.width, info.height, float(info.backing));
    }
    // The page's first pixel: white, unless the snapshot is empty.
    let px = rgba[..4].iter().map(u8::to_string).collect::<Vec<_>>().join(",");
    let scrolled = ask(web, view, "scrollBy(0, 100), scrollY", 8, 5000.0);
    let dirt = or(smoke_wait(web, Want::PageSaid, 2000.0), "(no dirt)");
    ask(web, view, "scrollTo(0, 0), 0", 9, 5000.0);
    let pointer = |kind, clicks| {
        web.pointer(view, PointerInput { kind, button: 0, clicks, mods: 0, x: 20.0, y: 12.0 });
    };
    pointer(PointerKind::Move, 0);
    let color = "new Promise(r => setTimeout(r, 100)).then(() => getComputedStyle(a).color)";
    let hovered = ask(web, view, color, 10, 5000.0);
    pointer(PointerKind::Down, 1);
    pointer(PointerKind::Up, 1);
    let in_page = or(smoke_wait(web, Want::NavAsked, 2000.0), "(no in-page navigation)");
    web.close(view);
    Ok(format!(
        "smoke: ready after {t_ready} ms: {said}
page check (isolated world): {checked}
snapshot {dims}, 5 runs ms:{times}, first pixel rgba {px}
scrollBy in the isolated world: {scrolled}, then the page said {dirt}
hover over the link: color {hovered}; click: {in_page}
"
    ))
}
