//! `Web` on the system's web engine, through shim/web.h: WebKit on macOS, WPE WebKit on Linux.
//!
//! Every call hands the shim pointers with the length of the slice they come from; it reads or writes no further and
//! keeps none of them. Ids are numbers the shim looks up, and one it does not know does nothing.

use std::cell::RefCell;

use tmdr_core::sys::{
    CallId, Eval, Fd, FrameInfo, KeyInput, NavId, NavKind, Peek, PeekFailed, PeekShot, PointerInput, PointerKind, Rect,
    RequestId, Role, SnapshotFailed, TaskId, Token, ViewId, ViewSize, Web, WebEvent, WebStartFailed, World,
};

use crate::{MainThread, ffi};

pub struct LiveWeb {
    _main: MainThread,
    /// Where an event's payload goes; it grows to the largest.
    payload: RefCell<Vec<u8>>,
}

impl LiveWeb {
    pub fn new(main: MainThread) -> LiveWeb {
        LiveWeb { _main: main, payload: RefCell::new(vec![0; 4096]) }
    }
}

impl Web for LiveWeb {
    fn start(&self) -> Result<(), WebStartFailed> {
        // SAFETY: on the main thread, as `LiveWeb` exists only there.
        match unsafe { ffi::web_start() } {
            0 => Ok(()),
            -1 => Err(WebStartFailed::Sandbox),
            -3 => Err(WebStartFailed::Gles),
            _ => Err(WebStartFailed::Display),
        }
    }

    fn wait(&self, timeout_ms: u32) {
        // SAFETY: takes a number. Nothing calls back into Rust.
        unsafe { ffi::web_wait(timeout_ms) };
    }

    fn next_event(&self) -> Option<WebEvent> {
        let mut head = ffi::WebEventHead::default();
        let mut payload = self.payload.borrow_mut();
        loop {
            // SAFETY: the struct the shim fills, and a slice's pointer and length.
            match unsafe { ffi::web_next_event(&raw mut head, payload.as_mut_ptr(), payload.len()) } {
                0 => return None,
                // The payload's length: the event is still queued.
                rc if rc < 0 => payload.resize(usize::try_from(-rc).expect("a length") + 1024, 0),
                _ => break,
            }
        }
        let len = usize::try_from(head.len).expect("a length that fitted the buffer");
        Some(event_of(&head, String::from_utf8_lossy(&payload[..len]).into_owned()))
    }

    fn watch_fd(&self, fd: Fd, token: Token) {
        // SAFETY: takes numbers.
        unsafe { ffi::web_watch_fd(fd.0, token.0) };
    }

    fn unwatch_fd(&self, fd: Fd) {
        // SAFETY: takes a number.
        unsafe { ffi::web_unwatch_fd(fd.0) }
    }

    fn now_ms(&self) -> f64 {
        // SAFETY: takes nothing.
        unsafe { ffi::web_now_ms() }
    }

    fn open(&self, role: Role, size: ViewSize, scheme: &str, user_script: &str) -> ViewId {
        let role = match role {
            Role::Page => ffi::WEB_ROLE_PAGE,
            Role::Engine => ffi::WEB_ROLE_ENGINE,
            Role::Worker => ffi::WEB_ROLE_WORKER,
        };
        let geometry = geometry_of(size);
        let (scheme, scheme_len) = (scheme.as_ptr(), scheme.len());
        // SAFETY: a struct the shim reads, and two slices' pointers and lengths.
        ViewId(unsafe {
            ffi::web_open(role, &raw const geometry, scheme, scheme_len, user_script.as_ptr(), user_script.len())
        })
    }

    fn close(&self, view: ViewId) {
        // SAFETY: takes a number the shim looks up.
        unsafe { ffi::web_close(view.0) }
    }

    fn resize(&self, view: ViewId, size: ViewSize) {
        let geometry = geometry_of(size);
        // SAFETY: a struct the shim reads.
        unsafe { ffi::web_resize(view.0, &raw const geometry) }
    }

    fn set_dark(&self, view: ViewId, dark: bool) {
        // SAFETY: takes numbers.
        unsafe { ffi::web_set_dark(view.0, dark.into()) }
    }

    fn set_scale(&self, scale: f64) {
        // SAFETY: takes a number.
        unsafe { ffi::web_set_scale(scale) }
    }

    fn load_url(&self, view: ViewId, url: &str) {
        // SAFETY: a slice's pointer and length.
        unsafe { ffi::web_load_url(view.0, url.as_ptr(), url.len()) }
    }

    fn load_html(&self, view: ViewId, html: &str, base: &str) {
        // SAFETY: two slices' pointers and lengths.
        unsafe { ffi::web_load_html(view.0, html.as_ptr(), html.len(), base.as_ptr(), base.len()) }
    }

    fn reload(&self, view: ViewId) {
        // SAFETY: takes a number.
        unsafe { ffi::web_reload(view.0) }
    }

    fn go_to(&self, view: ViewId, index: u32) -> bool {
        // SAFETY: takes numbers.
        unsafe { ffi::web_go_to(view.0, index) == 0 }
    }

    fn history(&self, view: ViewId) -> Option<String> {
        let mut out = vec![0; 65536];
        loop {
            // SAFETY: a slice's pointer and length.
            let rc = unsafe { ffi::web_history(view.0, out.as_mut_ptr(), out.len()) };
            match usize::try_from(rc) {
                Ok(len) => return Some(String::from_utf8_lossy(&out[..len]).into_owned()),
                // No such view.
                Err(_) if rc == -1 => return None,
                // Its length: too long for `out`.
                Err(_) => out.resize(usize::try_from(-rc).expect("a length") + 16, 0),
            }
        }
    }

    fn eval(&self, view: ViewId, world: World, how: Eval, script: &str, request: RequestId) {
        let world = match world {
            World::Page => 0,
            World::Isolated => 1,
        };
        let how = match how {
            Eval::Answer => ffi::WEB_EVAL_ANSWER,
            Eval::Run => ffi::WEB_EVAL_RUN,
            Eval::Now => ffi::WEB_EVAL_NOW,
        };
        // SAFETY: a slice's pointer and length.
        unsafe { ffi::web_eval(view.0, world, how, script.as_ptr(), script.len(), request.0) }
    }

    fn post(&self, view: ViewId, events_json: &str) {
        // SAFETY: a slice's pointer and length.
        unsafe { ffi::web_post(view.0, events_json.as_ptr(), events_json.len()) }
    }

    fn reply(&self, call: CallId, answer: Result<&str, &str>) {
        let (ok, text) = match answer {
            Ok(json) => (1, json),
            Err(message) => (0, message),
        };
        // SAFETY: a slice's pointer and length.
        unsafe { ffi::web_reply(call.0, ok, text.as_ptr(), text.len()) }
    }

    fn respond(&self, task: TaskId, status: u32, headers_json: &str, body: &str) {
        let (headers, headers_len) = (headers_json.as_ptr(), headers_json.len());
        // SAFETY: two slices' pointers and lengths.
        unsafe { ffi::web_respond(task.0, status, headers, headers_len, body.as_ptr(), body.len()) }
    }

    fn respond_file(&self, task: TaskId, path: &str) {
        // SAFETY: a slice's pointer and length.
        unsafe { ffi::web_respond_file(task.0, path.as_ptr(), path.len()) }
    }

    fn decide(&self, nav: NavId, allow: bool) {
        // SAFETY: takes numbers.
        unsafe { ffi::web_decide(nav.0, allow.into()) }
    }

    fn pointer(&self, view: ViewId, p: PointerInput) {
        let kind = match p.kind {
            PointerKind::Move => ffi::WEB_POINTER_MOVE,
            PointerKind::Down => ffi::WEB_POINTER_DOWN,
            PointerKind::Up => ffi::WEB_POINTER_UP,
            PointerKind::Drag => ffi::WEB_POINTER_DRAG,
            PointerKind::Leave => ffi::WEB_POINTER_LEAVE,
        };
        let event = ffi::WebPointer { kind, button: p.button, clicks: p.clicks, mods: p.mods.into(), x: p.x, y: p.y };
        // SAFETY: a struct the shim reads.
        unsafe { ffi::web_pointer(view.0, &raw const event) }
    }

    fn key(&self, view: ViewId, k: KeyInput<'_>) {
        let kind = if k.up { ffi::WEB_KEY_UP } else { ffi::WEB_KEY_DOWN };
        let event = ffi::WebKey { kind, code: k.code, mods: k.mods.into(), repeat: k.repeat.into() };
        // SAFETY: a struct the shim reads, and a slice's pointer and length.
        unsafe { ffi::web_key(view.0, &raw const event, k.text.as_ptr(), k.text.len()) }
    }

    fn insert_text(&self, view: ViewId, text: &str) {
        // SAFETY: a slice's pointer and length.
        unsafe { ffi::web_insert_text(view.0, text.as_ptr(), text.len()) }
    }

    fn snapshot(&self, view: ViewId, rect: Rect, px_w: u32, rgba: &mut [u8]) -> Result<FrameInfo, SnapshotFailed> {
        let rect = rect_of(rect);
        let mut info = ffi::WebFrameInfo { px_w, ..Default::default() };
        // SAFETY: a struct the shim reads, a slice's pointer and length, and the struct it fills. It waits for the
        // bitmap here and copies it, so nothing of it outlives the call.
        let code = unsafe { ffi::web_snapshot(view.0, &raw const rect, rgba.as_mut_ptr(), rgba.len(), &raw mut info) };
        if code == 0 { Ok(info_of(&info)) } else { Err(SnapshotFailed { code }) }
    }

    fn peek(&self, view: ViewId, k: Peek<'_>) {
        let rect = rect_of(k.rect);
        // SAFETY: a struct the shim reads, and three slices' pointers and lengths; it copies all of them before it
        // returns.
        unsafe {
            ffi::web_peek(
                view.0,
                &raw const rect,
                k.px_w,
                k.skip,
                k.rows,
                k.x0,
                k.x1,
                k.before.as_ptr(),
                k.before.len(),
                k.after.as_ptr(),
                k.after.len(),
                k.shm.as_ptr(),
                k.shm.len(),
                k.request.0,
            );
        }
    }

    fn peek_take(&self, request: RequestId, into: PeekShot<'_>) -> Result<FrameInfo, PeekFailed> {
        let PeekShot { hashes, masked, rgba } = into;
        let mut info = ffi::WebFrameInfo::default();
        // SAFETY: three slices' pointers and lengths, and the struct the shim fills.
        let code = unsafe {
            ffi::web_peek_take(
                request.0,
                hashes.as_mut_ptr(),
                hashes.len(),
                masked.as_mut_ptr(),
                masked.len(),
                rgba.as_mut_ptr(),
                rgba.len(),
                &raw mut info,
            )
        };
        let info = info_of(&info);
        if code == 0 { Ok(info) } else { Err(PeekFailed { code, info }) }
    }

    fn peek_stop(&self) {
        // SAFETY: takes nothing; it waits for the shim's own thread.
        unsafe { ffi::web_peek_stop() }
    }
}

fn geometry_of(size: ViewSize) -> ffi::WebGeometry {
    ffi::WebGeometry { css_w: size.css_w, css_h: size.css_h }
}

fn rect_of(rect: Rect) -> ffi::WebRect {
    ffi::WebRect { x: rect.x, y: rect.y, w: rect.w, h: rect.h }
}

fn info_of(info: &ffi::WebFrameInfo) -> FrameInfo {
    FrameInfo { width: info.width, height: info.height, ms: info.ms, backing: info.backing }
}

fn event_of(head: &ffi::WebEventHead, text: String) -> WebEvent {
    let view = ViewId(head.view);
    let (flag, extra) = (head.flag == 1, head.extra == 1);
    // Tokens are 32 bits wide; only ids need 64.
    let token = Token(head.id as u32);
    match head.kind {
        ffi::WEB_EV_CALL => WebEvent::Call { view, call: CallId(head.id), sync: flag, json: text },
        ffi::WEB_EV_PAGE_SAID => WebEvent::PageSaid { view, json: text },
        ffi::WEB_EV_EVALUATED => WebEvent::Evaluated { request: RequestId(head.id), ok: flag, json: text },
        ffi::WEB_EV_REQUEST => WebEvent::Request { view, task: TaskId(head.id), url: text },
        ffi::WEB_EV_REQUEST_STOPPED => WebEvent::RequestStopped { task: TaskId(head.id) },
        ffi::WEB_EV_NAV_ASKED => {
            WebEvent::NavAsked { view, nav: NavId(head.id), url: text, kind: nav_kind_of(head.flag), new_window: extra }
        }
        ffi::WEB_EV_NAV_STARTED => WebEvent::NavStarted { view },
        ffi::WEB_EV_NAV_COMMITTED => WebEvent::NavCommitted { view, url: text },
        ffi::WEB_EV_NAV_IN_PAGE => WebEvent::NavInPage { view, url: text },
        ffi::WEB_EV_NAV_FINISHED => WebEvent::NavFinished { view },
        ffi::WEB_EV_NAV_FAILED => WebEvent::NavFailed { view, url: text },
        ffi::WEB_EV_PROCESS_GONE => WebEvent::ProcessGone { view },
        ffi::WEB_EV_FD_READY => WebEvent::FdReady { token },
        ffi::WEB_EV_PATH_CHANGED => WebEvent::PathChanged { token },
        ffi::WEB_EV_PEEKED => WebEvent::Peeked { request: RequestId(head.id), ok: flag, shm: extra, json: text },
        // WEB_EV_SIGNAL, the only kind left.
        _ => WebEvent::Signal { token },
    }
}

fn nav_kind_of(flag: u32) -> NavKind {
    match flag {
        0 => NavKind::Link,
        1 => NavKind::BackForward,
        2 => NavKind::Reload,
        _ => NavKind::Other,
    }
}
