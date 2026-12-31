//! The web backend on its own: opens a page view, serves it a document over its scheme, and looks at the pixels, the
//! page script's messages, input and a peek. WebKit wants the main thread, so no libtest. No window shows.

use serde_json::{Value, json};
use tmdr_core::sys::{
    Eval, FrameInfo, KeyInput, Peek, PeekShot, PointerInput, PointerKind, Rect, RequestId, Role, ViewId, ViewSize, Web,
    WebEvent, World,
};
use tmdr_sys::{LiveWeb, MainThread};

const HTML: &str = r##"<!doctype html><html><head><meta charset="utf-8"><title>smoke</title>
<style>body{margin:0;background:#fff} #red{height:100px;background:#f00} #blue{height:50px;background:#00f}
a{display:block;height:50px;color:#00f} a:hover{color:#f00} p{margin:0;height:3000px}</style></head>
<body><div id="red"></div><div id="blue"></div><a id="a" href="#x">.</a><p></p>
<script>window.pageScriptRan = 1</script></body></html>"##;

const SCRIPT: &str = r#"window.webkit.messageHandlers.tmdr.postMessage({ t: "ready", url: location.href, text: "żółw" });
addEventListener("keydown", (e) => window.webkit.messageHandlers.tmdr.postMessage({ t: "key", key: e.key }));"#;

const HEADERS: &str = r#"{"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'","Cache-Control":"no-store"}"#;

const SIZE: ViewSize = ViewSize { css_w: 400, css_h: 300 };

struct Page {
    web: LiveWeb,
    view: ViewId,
}

impl Page {
    /// The first event `wanted` accepts, within ten seconds. Requests get HTML and navigations their way meanwhile.
    fn wait<T>(&self, what: &str, wanted: impl Fn(&WebEvent) -> Option<T>) -> T {
        let end = self.web.now_ms() + 10_000.0;
        while self.web.now_ms() < end {
            while let Some(event) = self.web.next_event() {
                let found = wanted(&event);
                match event {
                    WebEvent::Request { task, .. } => self.web.respond(task, 200, HEADERS, HTML),
                    WebEvent::NavAsked { nav, .. } => self.web.decide(nav, true),
                    _ => {}
                }
                if let Some(found) = found {
                    return found;
                }
            }
            self.web.wait(100);
        }
        panic!("no {what} came");
    }

    fn said(&self) -> String {
        self.wait("message of the page script", |event| match event {
            WebEvent::PageSaid { json, .. } => Some(json.clone()),
            _ => None,
        })
    }

    fn eval(&self, request: u64, script: &str) -> Result<String, String> {
        let request = RequestId(request);
        self.web.eval(self.view, World::Isolated, Eval::Answer, script, request);
        self.wait("answer", |event| match event {
            WebEvent::Evaluated { request: r, ok, json } if *r == request => {
                Some(if *ok { Ok(json.clone()) } else { Err(json.clone()) })
            }
            _ => None,
        })
    }
}

/// The pixel at CSS pixel (x, y) of a snapshot at the view's own scale.
fn pixel(rgba: &[u8], info: FrameInfo, x: u32, y: u32) -> [u8; 4] {
    let scale = info.width / SIZE.css_w;
    let at = ((y * scale * info.width + x * scale) * 4) as usize;
    rgba[at..at + 4].try_into().unwrap()
}

/// Displays may map sRGB colours a little.
fn close_to(got: [u8; 4], want: [u8; 4]) -> bool {
    got.iter().zip(want).all(|(a, b)| a.abs_diff(b) <= 40)
}

fn main() {
    let web = LiveWeb::new(MainThread::new().expect("the main thread"));
    web.start().expect("the web engine starts");
    let view = web.open(Role::Page, SIZE, "md", SCRIPT);
    let page = Page { web, view };
    page.web.load_url(view, "md://local/smoke.md");
    assert_eq!(parsed(&page.said()), json!({ "t": "ready", "text": "żółw", "url": "md://local/smoke.md" }));

    // The isolated world does not see the page's; the page's own scripts do not run.
    assert_eq!(page.eval(1, "String(window.pageScriptRan)").unwrap(), r#""undefined""#);
    assert_eq!(page.eval(2, "Promise.resolve([innerWidth, innerHeight])").unwrap(), "[400,300]");
    assert!(page.eval(3, "nothing.here").unwrap_err().contains("nothing"));
    assert_eq!(parsed(&page.web.history(view).unwrap()), json!({ "active": 0, "urls": ["md://local/smoke.md"] }));
    assert_eq!(page.web.history(ViewId(99)), None);

    let mut rgba = vec![0; 400 * 300 * 4 * 16];
    let info = page.web.snapshot(view, Rect::WHOLE, 0, &mut rgba).expect("a snapshot");
    let scale = info.width / SIZE.css_w;
    assert!(scale >= 1 && (info.width, info.height) == (400 * scale, 300 * scale), "{info:?}");
    for (y, want) in [(0, [255, 0, 0, 255]), (99, [255, 0, 0, 255]), (101, [0, 0, 255, 255]), (250, [255; 4])] {
        let got = pixel(&rgba, info, 200, y);
        assert!(close_to(got, want), "row {y}: {got:?}, not {want:?}");
    }
    // Too small a buffer is refused, not overrun; so is a view that is not there.
    assert_eq!(page.web.snapshot(view, Rect::WHOLE, 0, &mut [0; 16]).unwrap_err().code, -5);
    assert_eq!(page.web.snapshot(ViewId(99), Rect::WHOLE, 0, &mut rgba).unwrap_err().code, -1);

    peek(&page, scale, &rgba);
    what_the_page_said_is_there_with_the_snapshot(&page, &mut rgba);
    input(&page);
    page.web.close(view);
    println!("smoke: ok ({}x{} px, {:.1} ms)", info.width, info.height, info.ms);
}

/// Rows 90 to 110 of the page, red then blue, taken as a peek: the same pixels as the snapshot's.
fn peek(page: &Page, scale: u32, whole: &[u8]) {
    let request = RequestId(20);
    let rows = 20 * scale;
    page.web.peek(
        page.view,
        Peek {
            rect: Rect { x: 0, y: 80, w: 400, h: 40 },
            px_w: 400 * scale,
            skip: 10 * scale,
            rows,
            x0: 0,
            x1: 0,
            before: "'before'",
            after: "'after'",
            shm: "",
            request,
        },
    );
    let (ok, shm, json) = page.wait("peek", |event| match event {
        WebEvent::Peeked { request: r, ok, shm, json } if *r == request => Some((*ok, *shm, json.clone())),
        _ => None,
    });
    assert_eq!((ok, shm, json.as_str()), (true, false, r#"["before","after"]"#));
    let stride = (400 * scale * 4) as usize;
    let (mut hashes, mut masked) = (vec![0; rows as usize], vec![0; rows as usize]);
    let mut rgba = vec![0; stride * rows as usize];
    let info = page
        .web
        .peek_take(request, PeekShot { hashes: &mut hashes, masked: &mut masked, rgba: &mut rgba })
        .expect("the peek's pixels");
    assert_eq!((info.width, info.height), (400 * scale, rows));
    let from = stride * (90 * scale) as usize;
    assert!(rgba == whole[from..from + rgba.len()], "the peek shows other pixels than the snapshot");
    // Red rows hash alike, and not as blue ones.
    let half = (10 * scale) as usize;
    assert!(hashes[..half].iter().all(|h| *h == hashes[0]) && hashes[half..].iter().all(|h| *h == hashes[half]));
    assert_ne!(hashes[0], hashes[half]);
    let again = page.web.peek_take(request, PeekShot { hashes: &mut hashes, masked: &mut masked, rgba: &mut [] });
    assert_eq!(again.unwrap_err().code, -1);
}

/// A frame trusts this order (App::page_moved_on): a script asked before a snapshot has answered, and what the page
/// said meanwhile has arrived, when the snapshot is back.
fn what_the_page_said_is_there_with_the_snapshot(page: &Page, rgba: &mut [u8]) {
    for n in 0..20_u64 {
        let request = RequestId(100 + n);
        let script = format!("(webkit.messageHandlers.tmdr.postMessage({{ t: 'dirt', n: {n} }}), {n})");
        page.web.eval(page.view, World::Isolated, Eval::Now, &script, request);
        page.web.snapshot(page.view, Rect { x: 0, y: 0, w: 400, h: 20 }, 0, rgba).expect("a snapshot");
        let there: Vec<WebEvent> = std::iter::from_fn(|| page.web.next_event()).collect();
        let answered = there.iter().any(|e| *e == WebEvent::Evaluated { request, ok: true, json: n.to_string() });
        let said = there.iter().any(|e| matches!(e, WebEvent::PageSaid { json, .. } if parsed(json)["n"] == json!(n)));
        assert!(answered && said, "snapshot {n} came first: {there:?}");
    }
}

fn input(page: &Page) {
    let at = |kind, clicks| PointerInput { kind, button: 0, clicks, mods: 0, x: 20.0, y: 170.0 };
    page.web.pointer(page.view, at(PointerKind::Move, 0));
    let colour = "new Promise((r) => setTimeout(r, 200)).then(() => getComputedStyle(a).color)";
    assert_eq!(page.eval(30, colour).unwrap(), r#""rgb(255, 0, 0)""#);
    page.web.key(page.view, KeyInput { up: false, code: u32::from('k'), mods: 0, repeat: false, text: "k" });
    assert_eq!(parsed(&page.said()), json!({ "t": "key", "key": "k" }));
    page.web.pointer(page.view, at(PointerKind::Down, 1));
    page.web.pointer(page.view, at(PointerKind::Up, 1));
    let url = page.wait("navigation in the page", |event| match event {
        WebEvent::NavInPage { url, .. } => Some(url.clone()),
        _ => None,
    });
    assert_eq!(url, "md://local/smoke.md#x");
}

/// WebKit orders keys and escapes slashes as it likes.
fn parsed(json: &str) -> Value {
    serde_json::from_str(json).expect(json)
}
