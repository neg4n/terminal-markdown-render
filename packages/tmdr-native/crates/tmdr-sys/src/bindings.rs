// Written by tests/bindings.rs from shim/web.h and shim/plat.h; do not edit.

pub const PLAT_OWNED_SLOTS: u32 = 6;
pub const WEB_ROLE_PAGE: _bindgen_ty_1 = 0;
pub const WEB_ROLE_ENGINE: _bindgen_ty_1 = 1;
pub const WEB_ROLE_WORKER: _bindgen_ty_1 = 2;
pub type _bindgen_ty_1 = ::std::os::raw::c_uint;
pub const WEB_EV_CALL: _bindgen_ty_2 = 1;
pub const WEB_EV_PAGE_SAID: _bindgen_ty_2 = 2;
pub const WEB_EV_EVALUATED: _bindgen_ty_2 = 3;
pub const WEB_EV_REQUEST: _bindgen_ty_2 = 4;
pub const WEB_EV_REQUEST_STOPPED: _bindgen_ty_2 = 5;
pub const WEB_EV_NAV_ASKED: _bindgen_ty_2 = 6;
pub const WEB_EV_NAV_STARTED: _bindgen_ty_2 = 7;
pub const WEB_EV_NAV_COMMITTED: _bindgen_ty_2 = 8;
pub const WEB_EV_NAV_IN_PAGE: _bindgen_ty_2 = 9;
pub const WEB_EV_NAV_FINISHED: _bindgen_ty_2 = 10;
pub const WEB_EV_NAV_FAILED: _bindgen_ty_2 = 11;
pub const WEB_EV_PROCESS_GONE: _bindgen_ty_2 = 12;
pub const WEB_EV_FD_READY: _bindgen_ty_2 = 13;
pub const WEB_EV_PATH_CHANGED: _bindgen_ty_2 = 14;
pub const WEB_EV_SIGNAL: _bindgen_ty_2 = 15;
pub const WEB_EV_PEEKED: _bindgen_ty_2 = 16;
pub type _bindgen_ty_2 = ::std::os::raw::c_uint;
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct WebEventHead {
    pub kind: u32,
    pub view: u32,
    pub id: u64,
    pub flag: u32,
    pub extra: u32,
    pub len: u64,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of WebEventHead"][::std::mem::size_of::<WebEventHead>() - 32usize];
    ["Alignment of WebEventHead"][::std::mem::align_of::<WebEventHead>() - 8usize];
    [
        "Offset of field: WebEventHead::kind",
    ][::std::mem::offset_of!(WebEventHead, kind) - 0usize];
    [
        "Offset of field: WebEventHead::view",
    ][::std::mem::offset_of!(WebEventHead, view) - 4usize];
    [
        "Offset of field: WebEventHead::id",
    ][::std::mem::offset_of!(WebEventHead, id) - 8usize];
    [
        "Offset of field: WebEventHead::flag",
    ][::std::mem::offset_of!(WebEventHead, flag) - 16usize];
    [
        "Offset of field: WebEventHead::extra",
    ][::std::mem::offset_of!(WebEventHead, extra) - 20usize];
    [
        "Offset of field: WebEventHead::len",
    ][::std::mem::offset_of!(WebEventHead, len) - 24usize];
};
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct WebGeometry {
    pub css_w: u32,
    pub css_h: u32,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of WebGeometry"][::std::mem::size_of::<WebGeometry>() - 8usize];
    ["Alignment of WebGeometry"][::std::mem::align_of::<WebGeometry>() - 4usize];
    [
        "Offset of field: WebGeometry::css_w",
    ][::std::mem::offset_of!(WebGeometry, css_w) - 0usize];
    [
        "Offset of field: WebGeometry::css_h",
    ][::std::mem::offset_of!(WebGeometry, css_h) - 4usize];
};
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct WebRect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of WebRect"][::std::mem::size_of::<WebRect>() - 16usize];
    ["Alignment of WebRect"][::std::mem::align_of::<WebRect>() - 4usize];
    ["Offset of field: WebRect::x"][::std::mem::offset_of!(WebRect, x) - 0usize];
    ["Offset of field: WebRect::y"][::std::mem::offset_of!(WebRect, y) - 4usize];
    ["Offset of field: WebRect::w"][::std::mem::offset_of!(WebRect, w) - 8usize];
    ["Offset of field: WebRect::h"][::std::mem::offset_of!(WebRect, h) - 12usize];
};
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct WebFrameInfo {
    pub px_w: u32,
    pub width: u32,
    pub height: u32,
    pub _pad: u32,
    pub ms: f64,
    pub backing: f64,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of WebFrameInfo"][::std::mem::size_of::<WebFrameInfo>() - 32usize];
    ["Alignment of WebFrameInfo"][::std::mem::align_of::<WebFrameInfo>() - 8usize];
    [
        "Offset of field: WebFrameInfo::px_w",
    ][::std::mem::offset_of!(WebFrameInfo, px_w) - 0usize];
    [
        "Offset of field: WebFrameInfo::width",
    ][::std::mem::offset_of!(WebFrameInfo, width) - 4usize];
    [
        "Offset of field: WebFrameInfo::height",
    ][::std::mem::offset_of!(WebFrameInfo, height) - 8usize];
    [
        "Offset of field: WebFrameInfo::_pad",
    ][::std::mem::offset_of!(WebFrameInfo, _pad) - 12usize];
    [
        "Offset of field: WebFrameInfo::ms",
    ][::std::mem::offset_of!(WebFrameInfo, ms) - 16usize];
    [
        "Offset of field: WebFrameInfo::backing",
    ][::std::mem::offset_of!(WebFrameInfo, backing) - 24usize];
};
pub const WEB_POINTER_MOVE: _bindgen_ty_3 = 0;
pub const WEB_POINTER_DOWN: _bindgen_ty_3 = 1;
pub const WEB_POINTER_UP: _bindgen_ty_3 = 2;
pub const WEB_POINTER_DRAG: _bindgen_ty_3 = 3;
pub const WEB_POINTER_LEAVE: _bindgen_ty_3 = 4;
pub type _bindgen_ty_3 = ::std::os::raw::c_uint;
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct WebPointer {
    pub kind: u32,
    pub button: u32,
    pub clicks: u32,
    pub mods: u32,
    pub x: f64,
    pub y: f64,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of WebPointer"][::std::mem::size_of::<WebPointer>() - 32usize];
    ["Alignment of WebPointer"][::std::mem::align_of::<WebPointer>() - 8usize];
    [
        "Offset of field: WebPointer::kind",
    ][::std::mem::offset_of!(WebPointer, kind) - 0usize];
    [
        "Offset of field: WebPointer::button",
    ][::std::mem::offset_of!(WebPointer, button) - 4usize];
    [
        "Offset of field: WebPointer::clicks",
    ][::std::mem::offset_of!(WebPointer, clicks) - 8usize];
    [
        "Offset of field: WebPointer::mods",
    ][::std::mem::offset_of!(WebPointer, mods) - 12usize];
    ["Offset of field: WebPointer::x"][::std::mem::offset_of!(WebPointer, x) - 16usize];
    ["Offset of field: WebPointer::y"][::std::mem::offset_of!(WebPointer, y) - 24usize];
};
pub const WEB_KEY_DOWN: _bindgen_ty_4 = 0;
pub const WEB_KEY_UP: _bindgen_ty_4 = 1;
pub type _bindgen_ty_4 = ::std::os::raw::c_uint;
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct WebKey {
    pub kind: u32,
    pub code: u32,
    pub mods: u32,
    pub repeat: u32,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of WebKey"][::std::mem::size_of::<WebKey>() - 16usize];
    ["Alignment of WebKey"][::std::mem::align_of::<WebKey>() - 4usize];
    ["Offset of field: WebKey::kind"][::std::mem::offset_of!(WebKey, kind) - 0usize];
    ["Offset of field: WebKey::code"][::std::mem::offset_of!(WebKey, code) - 4usize];
    ["Offset of field: WebKey::mods"][::std::mem::offset_of!(WebKey, mods) - 8usize];
    [
        "Offset of field: WebKey::repeat",
    ][::std::mem::offset_of!(WebKey, repeat) - 12usize];
};
unsafe extern "C" {
    pub fn web_start() -> i32;
}
unsafe extern "C" {
    pub fn web_wait(timeout_ms: u32) -> u32;
}
unsafe extern "C" {
    pub fn web_watch_fd(fd: i32, token: u32) -> i32;
}
unsafe extern "C" {
    pub fn web_unwatch_fd(fd: i32);
}
unsafe extern "C" {
    pub fn web_next_event(head: *mut WebEventHead, payload: *mut u8, cap: usize) -> i64;
}
unsafe extern "C" {
    pub fn web_now_ms() -> f64;
}
unsafe extern "C" {
    pub fn web_open(
        role: u32,
        g: *const WebGeometry,
        scheme: *const u8,
        scheme_len: usize,
        user_script: *const u8,
        user_script_len: usize,
    ) -> u32;
}
unsafe extern "C" {
    pub fn web_close(view: u32);
}
unsafe extern "C" {
    pub fn web_resize(view: u32, g: *const WebGeometry);
}
unsafe extern "C" {
    pub fn web_set_dark(view: u32, dark: u32);
}
unsafe extern "C" {
    pub fn web_set_scale(scale: f64);
}
unsafe extern "C" {
    pub fn web_load_url(view: u32, url: *const u8, url_len: usize);
}
unsafe extern "C" {
    pub fn web_load_html(
        view: u32,
        html: *const u8,
        html_len: usize,
        base: *const u8,
        base_len: usize,
    );
}
unsafe extern "C" {
    pub fn web_reload(view: u32);
}
unsafe extern "C" {
    pub fn web_go_to(view: u32, index: u32) -> i32;
}
unsafe extern "C" {
    pub fn web_history(view: u32, out: *mut u8, cap: usize) -> i64;
}
pub const WEB_EVAL_ANSWER: _bindgen_ty_5 = 0;
pub const WEB_EVAL_RUN: _bindgen_ty_5 = 1;
pub const WEB_EVAL_NOW: _bindgen_ty_5 = 2;
pub type _bindgen_ty_5 = ::std::os::raw::c_uint;
unsafe extern "C" {
    pub fn web_eval(
        view: u32,
        world: u32,
        how: u32,
        script: *const u8,
        script_len: usize,
        request: u64,
    );
}
unsafe extern "C" {
    pub fn web_post(view: u32, events_json: *const u8, len: usize);
}
unsafe extern "C" {
    pub fn web_reply(call: u64, ok: u32, json: *const u8, len: usize);
}
unsafe extern "C" {
    pub fn web_respond(
        task: u64,
        status: u32,
        headers_json: *const u8,
        headers_len: usize,
        body: *const u8,
        body_len: usize,
    );
}
unsafe extern "C" {
    pub fn web_respond_file(task: u64, path: *const u8, path_len: usize);
}
unsafe extern "C" {
    pub fn web_decide(nav: u64, allow: u32);
}
unsafe extern "C" {
    pub fn web_pointer(view: u32, p: *const WebPointer);
}
unsafe extern "C" {
    pub fn web_key(view: u32, k: *const WebKey, text: *const u8, text_len: usize);
}
unsafe extern "C" {
    pub fn web_insert_text(view: u32, text: *const u8, text_len: usize);
}
unsafe extern "C" {
    pub fn web_snapshot(
        view: u32,
        rect: *const WebRect,
        rgba: *mut u8,
        cap: usize,
        out: *mut WebFrameInfo,
    ) -> i32;
}
unsafe extern "C" {
    pub fn web_peek(
        view: u32,
        rect: *const WebRect,
        px_w: u32,
        skip: u32,
        rows: u32,
        x0: u32,
        x1: u32,
        before: *const u8,
        before_len: usize,
        after: *const u8,
        after_len: usize,
        shm: *const u8,
        shm_len: usize,
        request: u64,
    );
}
unsafe extern "C" {
    pub fn web_peek_take(
        request: u64,
        hashes: *mut u64,
        rows: usize,
        masked: *mut u64,
        masked_rows: usize,
        rgba: *mut u8,
        cap: usize,
        out: *mut WebFrameInfo,
    ) -> i32;
}
unsafe extern "C" {
    pub fn web_peek_stop();
}
unsafe extern "C" {
    pub fn web_push_event(
        kind: u32,
        view: u32,
        id: u64,
        flag: u32,
        extra: u32,
        payload: *const ::std::os::raw::c_void,
        len: usize,
    );
}
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct PlatStat {
    pub dev: u64,
    pub ino: u64,
    pub mode: u32,
    pub nlink: u32,
    pub uid: u32,
    pub gid: u32,
    pub size: u64,
    pub mtime_ms: f64,
    pub ctime_ms: f64,
    pub birthtime_ms: f64,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of PlatStat"][::std::mem::size_of::<PlatStat>() - 64usize];
    ["Alignment of PlatStat"][::std::mem::align_of::<PlatStat>() - 8usize];
    ["Offset of field: PlatStat::dev"][::std::mem::offset_of!(PlatStat, dev) - 0usize];
    ["Offset of field: PlatStat::ino"][::std::mem::offset_of!(PlatStat, ino) - 8usize];
    [
        "Offset of field: PlatStat::mode",
    ][::std::mem::offset_of!(PlatStat, mode) - 16usize];
    [
        "Offset of field: PlatStat::nlink",
    ][::std::mem::offset_of!(PlatStat, nlink) - 20usize];
    ["Offset of field: PlatStat::uid"][::std::mem::offset_of!(PlatStat, uid) - 24usize];
    ["Offset of field: PlatStat::gid"][::std::mem::offset_of!(PlatStat, gid) - 28usize];
    [
        "Offset of field: PlatStat::size",
    ][::std::mem::offset_of!(PlatStat, size) - 32usize];
    [
        "Offset of field: PlatStat::mtime_ms",
    ][::std::mem::offset_of!(PlatStat, mtime_ms) - 40usize];
    [
        "Offset of field: PlatStat::ctime_ms",
    ][::std::mem::offset_of!(PlatStat, ctime_ms) - 48usize];
    [
        "Offset of field: PlatStat::birthtime_ms",
    ][::std::mem::offset_of!(PlatStat, birthtime_ms) - 56usize];
};
#[repr(C)]
#[derive(Debug, Default, Copy, Clone)]
pub struct PlatWinsize {
    pub cols: u32,
    pub rows: u32,
    pub px_w: u32,
    pub px_h: u32,
}
#[allow(clippy::unnecessary_operation, clippy::identity_op)]
const _: () = {
    ["Size of PlatWinsize"][::std::mem::size_of::<PlatWinsize>() - 16usize];
    ["Alignment of PlatWinsize"][::std::mem::align_of::<PlatWinsize>() - 4usize];
    [
        "Offset of field: PlatWinsize::cols",
    ][::std::mem::offset_of!(PlatWinsize, cols) - 0usize];
    [
        "Offset of field: PlatWinsize::rows",
    ][::std::mem::offset_of!(PlatWinsize, rows) - 4usize];
    [
        "Offset of field: PlatWinsize::px_w",
    ][::std::mem::offset_of!(PlatWinsize, px_w) - 8usize];
    [
        "Offset of field: PlatWinsize::px_h",
    ][::std::mem::offset_of!(PlatWinsize, px_h) - 12usize];
};
unsafe extern "C" {
    pub fn plat_clipboard_write(text: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_open_url(url: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_reveal(path: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_display_scale(rows: u32, px_h: u32) -> f64;
}
unsafe extern "C" {
    pub fn plat_shm_put(
        name: *const u8,
        name_len: usize,
        data: *const u8,
        len: usize,
    ) -> i32;
}
unsafe extern "C" {
    pub fn plat_shm_unlink(name: *const u8, name_len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_temp_put(
        data: *const u8,
        len: usize,
        path_out: *mut u8,
        cap: usize,
    ) -> i32;
}
unsafe extern "C" {
    pub fn plat_watch_path(path: *const u8, len: usize, token: u32) -> i32;
}
unsafe extern "C" {
    pub fn plat_unwatch_path(token: u32);
}
unsafe extern "C" {
    pub fn plat_watch_signal(signo: i32, token: u32) -> i32;
}
unsafe extern "C" {
    pub fn plat_tty_open() -> i32;
}
unsafe extern "C" {
    pub fn plat_tty_raw(fd: i32) -> i32;
}
unsafe extern "C" {
    pub fn plat_tty_restore(fd: i32);
}
unsafe extern "C" {
    pub fn plat_tty_size(fd: i32, out: *mut PlatWinsize) -> i32;
}
unsafe extern "C" {
    pub fn plat_isatty(fd: i32) -> i32;
}
unsafe extern "C" {
    pub fn plat_crash_reset(fd: i32, reset: *const u8, len: usize);
}
unsafe extern "C" {
    pub fn plat_crash_note(text: *const ::std::os::raw::c_char);
}
unsafe extern "C" {
    pub fn plat_crash_owned(slot: u32, shm: u32, name: *const u8, len: usize);
}
unsafe extern "C" {
    pub fn plat_read(fd: i32, buf: *mut u8, cap: usize) -> i64;
}
unsafe extern "C" {
    pub fn plat_write(fd: i32, buf: *const u8, len: usize) -> i64;
}
unsafe extern "C" {
    pub fn plat_write_all(fd: i32, buf: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_write_ended_by() -> i32;
}
unsafe extern "C" {
    pub fn plat_tty_drop_output(fd: i32);
}
unsafe extern "C" {
    pub fn plat_close(fd: i32);
}
unsafe extern "C" {
    pub fn plat_stat(
        path: *const u8,
        len: usize,
        follow: u32,
        out: *mut PlatStat,
    ) -> i32;
}
unsafe extern "C" {
    pub fn plat_realpath(path: *const u8, len: usize, out: *mut u8, cap: usize) -> i64;
}
unsafe extern "C" {
    pub fn plat_readdir(path: *const u8, len: usize, out: *mut u8, cap: usize) -> i64;
}
unsafe extern "C" {
    pub fn plat_mkdir_all(path: *const u8, len: usize, mode: u32) -> i32;
}
unsafe extern "C" {
    pub fn plat_unlink(path: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_unix_listen(path: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_unix_accept(fd: i32) -> i32;
}
unsafe extern "C" {
    pub fn plat_unix_connect(path: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_pid() -> i32;
}
unsafe extern "C" {
    pub fn plat_ppid() -> i32;
}
unsafe extern "C" {
    pub fn plat_alive(pid: i32) -> i32;
}
unsafe extern "C" {
    pub fn plat_access(path: *const u8, len: usize, mode: i32) -> i32;
}
unsafe extern "C" {
    pub fn plat_mkdtemp(prefix: *const u8, len: usize, out: *mut u8, cap: usize) -> i64;
}
unsafe extern "C" {
    pub fn plat_rmdir(path: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_write_path(
        path: *const u8,
        len: usize,
        data: *const u8,
        data_len: usize,
    ) -> i32;
}
unsafe extern "C" {
    pub fn plat_hostname(out: *mut u8, cap: usize) -> i64;
}
unsafe extern "C" {
    pub fn plat_sleep_ms(ms: u32);
}
unsafe extern "C" {
    pub fn plat_tty_ask(
        in_fd: i32,
        out_fd: i32,
        query: *const u8,
        len: usize,
        end: u8,
        out: *mut u8,
        cap: usize,
        timeout_ms: u32,
    ) -> i64;
}
unsafe extern "C" {
    pub fn plat_log_open(path: *const u8, len: usize) -> i32;
}
unsafe extern "C" {
    pub fn plat_cpu_ms() -> f64;
}
unsafe extern "C" {
    pub fn plat_row_hashes(
        rgba: *const u8,
        len: usize,
        w: u32,
        from: u32,
        out: *mut u64,
        rows: usize,
    );
}
unsafe extern "C" {
    pub fn plat_row_hashes_split(
        rgba: *const u8,
        len: usize,
        w: u32,
        from: u32,
        x0: u32,
        x1: u32,
        out: *mut u64,
        rows: usize,
        masked: *mut u64,
        masked_rows: usize,
    );
}
