// Drives web.h and plat.h on Windows and says what held: `harness plat`, `harness web <folder for pictures>` and
// `harness console [conpty.dll]`. A check for .github/workflows/native-windows.yml, no part of tmdr.
#include "win.h"

#include <objbase.h>
#include <shellapi.h>
#include <wincodec.h>

#include <cmath>
#include <cstdio>
#include <functional>
#include <map>
#include <thread>
#include <vector>

using std::string;
using std::to_string;

static int failures;

static void report(bool ok, const char *what, const string &detail = "") {
    if (!ok) failures++;
    printf("%s  %s%s%s\n", ok ? "ok  " : "FAIL", what, detail.empty() ? "" : ": ", detail.substr(0, 400).c_str());
    fflush(stdout);
}

// The condition first: the detail often shows what it left behind.
#define check(condition, ...)         \
    do {                              \
        bool held = (condition);      \
        report(held, __VA_ARGS__);    \
    } while (0)

static void note(const string &s) {
    printf("      %s\n", s.c_str());
    fflush(stdout);
}

static const uint8_t *u(const string &s) { return (const uint8_t *)s.data(); }
static string num(double v) {
    char b[32];
    snprintf(b, sizeof b, "%.1f", v);
    return b;
}

// ------------------------------------------------------------------ events

struct Event {
    WebEventHead head = {};
    string text;
};

static std::vector<uint8_t> scratch(1 << 16);

static bool next_event(Event *e) {
    int64_t rc = web_next_event(&e->head, scratch.data(), scratch.size());
    if (rc < 0) {
        scratch.resize((size_t)-rc);
        rc = web_next_event(&e->head, scratch.data(), scratch.size());
    }
    if (rc != 1) return false;
    e->text.assign((const char *)scratch.data(), (size_t)e->head.len);
    return true;
}

// What answers scheme requests, calls and navigations while a check waits for something else.
static std::function<void(const Event &)> serve;
static std::vector<uint32_t> seen;  // kinds of events

static bool wait_for(std::function<bool(const Event &)> want, uint32_t ms, Event *out = nullptr) {
    double end = web_now_ms() + ms;
    for (;;) {
        Event e;
        while (next_event(&e)) {
            seen.push_back(e.head.kind);
            if (serve) serve(e);
            if (!want(e)) continue;
            if (out) *out = e;
            return true;
        }
        double left = end - web_now_ms();
        if (left <= 0) return false;
        web_wait((uint32_t)left + 1);
    }
}

static bool wait_kind(uint32_t kind, uint32_t ms, Event *out = nullptr) {
    return wait_for([=](const Event &e) { return e.head.kind == kind; }, ms, out);
}

static void idle(uint32_t ms) {
    wait_for([](const Event &) { return false; }, ms);
}

// ------------------------------------------------------------------ plat

static void run_plat() {
    char temp[MAX_PATH];
    GetTempPathA(MAX_PATH, temp);
    uint8_t buf[4096];
    PlatStat st;
    string start = temp;
    int64_t n = plat_realpath(u(start), start.size(), buf, sizeof buf);
    check(n > 0 && buf[0] == '/' && buf[2] == ':', "plat_realpath answers a POSIX form", n > 0 ? string((char *)buf, (size_t)n) : to_string(n));
    string root((char *)buf, (size_t)(n > 0 ? n : 0));
    string prefix = root + "/tmdr harness \xc3\xa9-";
    n = plat_mkdtemp(u(prefix), prefix.size(), buf, sizeof buf);
    string dir((char *)buf, (size_t)(n > 0 ? n : 0));
    check(n == (int64_t)prefix.size() + 6, "plat_mkdtemp", dir);

    string file = dir + "/one.md", deep = dir + "/a/b/c", gone = dir + "/none.md";
    check(plat_write_path(u(file), file.size(), u("hello"), 5) == 0, "plat_write_path");
    int32_t rc = plat_stat(u(file), file.size(), 1, &st);
    check(rc == 0 && st.size == 5 && (st.mode & 0xF000) == 0x8000 && std::fabs(st.mtime_ms - (double)time(nullptr) * 1000) < 5000 && st.ino, "plat_stat of a file",
          "mode " + to_string(st.mode) + " nlink " + to_string(st.nlink));
    check(plat_stat(u(dir), dir.size(), 1, &st) == 0 && (st.mode & 0xF000) == 0x4000, "plat_stat of a folder");
    check((rc = plat_stat(u(gone), gone.size(), 1, &st)) == -2, "plat_stat of nothing is ENOENT", to_string(rc));
    string under = file + "/x";
    check((rc = plat_stat(u(under), under.size(), 1, &st)) == -20, "plat_stat under a file is ENOTDIR", to_string(rc));
    string bad = dir + "/a*b?";
    check((rc = plat_stat(u(bad), bad.size(), 1, &st)) == -2, "plat_stat of a name Windows does not allow", to_string(rc));
    check(plat_mkdir_all(u(deep), deep.size(), 0700) == 0 && plat_mkdir_all(u(deep), deep.size(), 0700) == 0, "plat_mkdir_all, twice");
    check((rc = plat_mkdir_all(u(file), file.size(), 0700)) == -17, "plat_mkdir_all over a file is EEXIST", to_string(rc));
    n = plat_readdir(u(dir), dir.size(), buf, sizeof buf);
    check(n == 9 && !memcmp(buf, "a\0one.md\0", 9), "plat_readdir", to_string(n));
    check(plat_readdir(u(dir), dir.size(), buf, 4) == -34, "plat_readdir into too little room is ERANGE");
    check((rc = (int32_t)plat_readdir(u(file), file.size(), buf, sizeof buf)) == -20, "plat_readdir of a file is ENOTDIR", to_string(rc));
    check((rc = plat_unlink(u(dir), dir.size())) == -1, "plat_unlink of a folder is EPERM", to_string(rc));
    check((rc = plat_rmdir(u(dir), dir.size())) == -66, "plat_rmdir of a full folder is ENOTEMPTY", to_string(rc));
    check(plat_access(u(file), file.size(), 4) == 0 && plat_access(u(file), file.size(), 1) == -13, "plat_access: readable, no program");
    string cmd = "/C:/Windows/System32/cmd.exe";
    check(plat_access(u(cmd), cmd.size(), 1) == 0, "plat_access: cmd.exe runs");
    string longer = dir + "/" + string(120, 'l') + "/" + string(120, 'm') + "/" + string(120, 'n');
    string inside = longer + "/f.md";
    check(plat_mkdir_all(u(longer), longer.size(), 0700) == 0 && plat_write_path(u(inside), inside.size(), u("x"), 1) == 0 && plat_stat(u(inside), inside.size(), 1, &st) == 0,
          "a path of more than 260 characters");

    // Watches
    check(plat_watch_path(u(file), file.size(), 71) == 0, "plat_watch_path of a file");
    check(plat_watch_path(u(dir), dir.size(), 72) == 0, "plat_watch_path of a folder");
    check((rc = plat_watch_path(u(gone), gone.size(), 73)) == -2, "plat_watch_path of nothing is ENOENT", to_string(rc));
    idle(100);
    auto told = [](uint64_t token) { return [token](const Event &e) { return e.head.kind == WEB_EV_PATH_CHANGED && e.head.id == token; }; };
    double t0 = web_now_ms();
    plat_write_path(u(file), file.size(), u("hello again"), 11);
    check(wait_for(told(71), 2000), "a write tells the file's watch", num(web_now_ms() - t0) + " ms");
    idle(200);
    string other = dir + "/two.md";
    plat_write_path(u(other), other.size(), u("2"), 1);
    int mine = 0, folder = 0;
    wait_for([&](const Event &e) { return mine += e.head.id == 71, folder += e.head.id == 72, false; }, 300);
    check(!mine && folder, "another file tells the folder's watch only", to_string(mine) + "/" + to_string(folder));
    std::wstring w_other = win_native(u(other), other.size()), w_file = win_native(u(file), file.size());
    MoveFileExW(w_other.c_str(), w_file.c_str(), MOVEFILE_REPLACE_EXISTING);
    check(wait_for(told(71), 2000), "an editor's replace tells the file's watch");
    idle(200);
    plat_write_path(u(file), file.size(), u("later"), 5);
    check(wait_for(told(71), 2000), "and the watch goes on after it");
    plat_unlink(u(file), file.size());
    check(wait_for(told(71), 2000), "a removal tells it");
    plat_unwatch_path(71);
    plat_unwatch_path(72);
    idle(100);
    plat_write_path(u(file), file.size(), u("later"), 5);
    check(!wait_kind(WEB_EV_PATH_CHANGED, 300), "nothing comes after plat_unwatch_path");

    // Sockets
    string path = dir + "/s.sock";
    int32_t server = plat_unix_listen(u(path), path.size());
    check(server >= 0, "plat_unix_listen", to_string(server));
    check(plat_stat(u(path), path.size(), 1, &st) == 0 && (st.mode & 0xF000) == 0xC000, "plat_stat says it is a socket", to_string(st.mode));
    check((rc = plat_unix_listen(u(path), path.size())) == -48, "a second listener is EADDRINUSE", to_string(rc));
    check(web_watch_fd(server, 5) == 0 && web_watch_fd(server, 5) == -1, "web_watch_fd, once");
    check(!wait_kind(WEB_EV_FD_READY, 100), "a quiet socket says nothing");
    int32_t client = plat_unix_connect(u(path), path.size());
    check(client >= 0 && wait_kind(WEB_EV_FD_READY, 1000), "a connection ends the wait");
    int32_t peer = plat_unix_accept(server);
    check(peer >= 0 && plat_unix_accept(server) == -35, "plat_unix_accept, then EAGAIN");
    check(plat_read(peer, buf, sizeof buf) == -35, "an empty socket is EAGAIN");
    web_watch_fd(peer, 6);
    std::thread late([client] {
        Sleep(50);
        plat_write_all(client, u("ping\n"), 5);
    });
    Event e;
    t0 = web_now_ms();
    bool came = wait_kind(WEB_EV_FD_READY, 1000, &e);
    double took = web_now_ms() - t0;
    late.join();
    check(came && e.head.id == 6 && plat_read(peer, buf, sizeof buf) == 5 && !memcmp(buf, "ping\n", 5), "bytes come through", num(took) + " ms, sent after 50");
    plat_write_all(client, u("more"), 4);
    check(wait_kind(WEB_EV_FD_READY, 1000) && wait_kind(WEB_EV_FD_READY, 1000), "unread bytes tell again at the next wait");
    plat_read(peer, buf, sizeof buf);
    plat_close(client);
    check(wait_kind(WEB_EV_FD_READY, 1000) && plat_read(peer, buf, sizeof buf) == 0, "the end of the other side reads as 0");
    web_unwatch_fd(peer);
    web_unwatch_fd(server);
    plat_close(peer);
    plat_close(server);
    check((rc = plat_unix_connect(u(path), path.size())) == -61, "a socket nobody serves is ECONNREFUSED", to_string(rc));
    check(plat_unlink(u(path), path.size()) == 0, "plat_unlink of a socket");
    check((rc = plat_unix_connect(u(path), path.size())) == -2, "no socket is ENOENT", to_string(rc));

    // Processes
    check(plat_alive(plat_pid()) == 1 && plat_alive(0x7ffffff0) == 0, "plat_alive");
    check(plat_ppid() > 1 && plat_alive(plat_ppid()) == 1, "plat_ppid", to_string(plat_ppid()));
    n = plat_hostname(buf, sizeof buf);
    check(n > 0, "plat_hostname");
    t0 = web_now_ms();
    web_wait(50);
    took = web_now_ms() - t0;
    check(took >= 49 && took < 80, "web_wait keeps its time", num(took) + " ms");

    // What goes to the terminal
    std::vector<uint8_t> frame(1800 * 1200 * 4, 7);
    t0 = web_now_ms();
    int32_t len = plat_temp_put(frame.data(), frame.size(), buf, sizeof buf);
    took = web_now_ms() - t0;
    string at((char *)buf, (size_t)(len > 0 ? len : 0));
    check(len > 0 && at.find("tty-graphics-protocol") != string::npos && at[1] == ':' && at.find('~') == string::npos, "plat_temp_put", num(took) + " ms for 8.6 MB, " + at);
    check(plat_stat(u(at), at.size(), 1, &st) == 0 && st.size == frame.size() && plat_unlink(u(at), at.size()) == 0, "Windows' own form of a path works too");
    string name = "tmdr-harness-1";
    t0 = web_now_ms();
    check(plat_shm_put(u(name), name.size(), frame.data(), frame.size()) == 0, "plat_shm_put", num(web_now_ms() - t0) + " ms for 8.6 MB");
    HANDLE m = OpenFileMappingW(FILE_MAP_READ, FALSE, L"tmdr-harness-1");
    void *view = m ? MapViewOfFile(m, FILE_MAP_READ, 0, 0, 0) : nullptr;
    check(view && !memcmp(view, frame.data(), frame.size()), "a terminal can open it by name");
    if (view) UnmapViewOfFile(view);
    if (m) CloseHandle(m);
    check(plat_shm_unlink(u(name), name.size()) == 0 && !OpenFileMappingW(FILE_MAP_READ, FALSE, L"tmdr-harness-1"), "plat_shm_unlink");
    string clip = "tmdr \xe2\x9c\x93";
    rc = plat_clipboard_write(u(clip), clip.size());
    note("plat_clipboard_write " + to_string(rc) + ", plat_display_scale " + num(plat_display_scale()) + ", desktop " + to_string(win_has_desktop()));
    if (rc == 0 && OpenClipboard(nullptr)) {
        auto *text = (const wchar_t *)GetClipboardData(CF_UNICODETEXT);
        check(text && !wcscmp(text, L"tmdr \x2713"), "the clipboard holds the text");
        CloseClipboard();
    }
    check(plat_open_url(u("C:\\Windows\\System32\\calc.exe"), 28) == -1, "plat_open_url refuses a program");
    string log = dir + "/log";
    int32_t fd = plat_log_open(u(log), log.size());
    check(fd >= 0 && plat_write_all(fd, u("line\n"), 5) == 0, "plat_log_open");
    plat_close(fd);
    check(plat_stat(u(log), log.size(), 1, &st) == 0 && st.size == 5, "the log is written");
    uint64_t hashes[2];
    plat_row_hashes(frame.data(), 32, 4, 0, hashes, 2);
    check(hashes[0] == hashes[1] && hashes[0], "plat_row_hashes");

    // Removes what this made, by name.
    for (auto &f : {file, log, inside}) plat_unlink(u(f), f.size());
    string up = longer;
    for (int i = 0; i < 3; i++) {
        plat_rmdir(u(up), up.size());
        up = up.substr(0, up.find_last_of('/'));
    }
    for (string d : {deep, dir + "/a/b", dir + "/a", dir}) rc = plat_rmdir(u(d), d.size());
    check(rc == 0, "plat_rmdir cleans up", to_string(rc));
}

// ------------------------------------------------------------------ web

static string pictures;

static void save_png(const string &name, const std::vector<uint8_t> &rgba, uint32_t w, uint32_t h) {
    IWICImagingFactory *f = nullptr;
    IWICBitmap *bitmap = nullptr;
    IWICStream *out = nullptr;
    IWICBitmapEncoder *encoder = nullptr;
    IWICBitmapFrameEncode *frame = nullptr;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, __uuidof(IWICImagingFactory), (void **)&f);
    if (!f) return;
    std::wstring path = win_wide((pictures + "\\" + name).data(), pictures.size() + 1 + name.size());
    bool ok = SUCCEEDED(f->CreateBitmapFromMemory(w, h, GUID_WICPixelFormat32bppRGBA, w * 4, w * h * 4, (BYTE *)rgba.data(), &bitmap)) && SUCCEEDED(f->CreateStream(&out)) &&
              SUCCEEDED(out->InitializeFromFilename(path.c_str(), GENERIC_WRITE)) && SUCCEEDED(f->CreateEncoder(GUID_ContainerFormatPng, nullptr, &encoder)) &&
              SUCCEEDED(encoder->Initialize(out, WICBitmapEncoderNoCache)) && SUCCEEDED(encoder->CreateNewFrame(&frame, nullptr)) && SUCCEEDED(frame->Initialize(nullptr)) &&
              SUCCEEDED(frame->WriteSource(bitmap, nullptr)) && SUCCEEDED(frame->Commit()) && SUCCEEDED(encoder->Commit());
    note("wrote " + name + (ok ? "" : ": failed"));
    for (IUnknown *x : {(IUnknown *)frame, (IUnknown *)encoder, (IUnknown *)out, (IUnknown *)bitmap, (IUnknown *)f}) {
        if (x) x->Release();
    }
}

static const char PAGE_CSP[] = R"({"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src md:","Cache-Control":"no-store"})";

// Row i of the ladder is 10 CSS pixels high and has i in its colour.
static const char PAGE[] = R"html(<!doctype html><html><head><meta charset="utf-8"><title>smoke</title><style>
body{margin:0;font:20px "Segoe UI",sans-serif;background:#fff;color:#111} a{color:rgb(0,0,255)} a:hover{color:rgb(255,0,0)}
#b{transition:opacity .1s linear} #b.off{opacity:0} #ladder{position:absolute;left:700px;top:0;width:200px} #ladder div{height:10px}
@media (prefers-color-scheme: dark){body{background:rgb(13,17,23);color:#eee}}</style></head><body>
<a id="a" href="#x">LINK</a> <a id="b2" href="md://local/two.md">NEXT</a> <a id="t" target="_blank" href="https://example.com/">OUT</a><div id="b">box</div>
<p>The quick brown fox jumps over the lazy dog. Zażółć gęślą jaźń. 日本語 العربية &#128512;</p>
<input id="field" value="abc"> <img id="pic" src="md://local/pic.png" width="64" height="64"> <img id="none" src="md://local/none.png">
<svg width="120" height="60"><path d="M5 55 C 40 0, 80 0, 115 55" stroke="green" fill="none" stroke-width="3"/></svg>
<div style="height:4000px"></div><div id="ladder">LADDER</div><script>window.pageScriptRan = 1</script></body></html>)html";

static const char SCRIPT[] = R"js(
window.webkit.messageHandlers.tmdr.postMessage({ t: "ready", url: location.href });
let raf = 0; (function f() { raf++; requestAnimationFrame(f) })(); globalThis.rafCount = () => raf;
document.addEventListener("scroll", () => window.webkit.messageHandlers.tmdr.postMessage({ t: "dirt", sy: scrollY }), { capture: true, passive: true });
)js";

static uint64_t request = 100;

static bool eval(uint32_t view, uint32_t world, uint32_t raw, const string &script, string *out, uint32_t ms = 10000) {
    uint64_t id = ++request;
    web_eval(view, world, raw, u(script), script.size(), id);
    Event e;
    if (!wait_for([id](const Event &x) { return x.head.kind == WEB_EV_EVALUATED && x.head.id == id; }, ms, &e)) {
        *out = "(no answer)";
        return false;
    }
    *out = e.text;
    return e.head.flag != 0;
}

static string value(uint32_t view, const string &script, uint32_t world = 1) {
    string out;
    eval(view, world, 0, script, &out);
    return out;
}

struct Frame {
    std::vector<uint8_t> rgba;
    WebFrameInfo info = {};
    int32_t rc = 0;
    // The colour of a CSS pixel.
    int red(double x, double y) const { return at(x, y, 0); }
    int at(double x, double y, int c) const {
        size_t i = ((size_t)(y * info.backing) * info.width + (size_t)(x * info.backing)) * 4 + (size_t)c;
        return i < rgba.size() ? rgba[i] : -1;
    }
};

static Frame snap(uint32_t view, WebRect r = {0, 0, 0, 0}, uint32_t px_w = 0) {
    Frame f;
    f.rgba.resize(3000 * 3000 * 4);
    f.info.px_w = px_w;
    f.rc = web_snapshot(view, &r, f.rgba.data(), f.rgba.size(), &f.info);
    f.rgba.resize((size_t)f.info.width * f.info.height * 4);
    return f;
}

static string size_of(const Frame &f) { return "rc " + to_string(f.rc) + ", " + to_string(f.info.width) + "x" + to_string(f.info.height) + ", " + num(f.info.ms) + " ms"; }

// The rung of the ladder at a CSS y of the frame: red * 256 + green.
static int rung(const Frame &f, double y) { return f.at(800, y, 0) * 256 + f.at(800, y, 1); }

static void run_web() {
    double t0 = web_now_ms();
    int32_t rc = web_start();
    check(rc == 0, "web_start", to_string(rc) + ", " + num(web_now_ms() - t0) + " ms");
    if (rc) return;
    web_set_scale(2);
    WebGeometry size = {900, 600};
    t0 = web_now_ms();
    uint32_t page = web_open(WEB_ROLE_PAGE, &size, u("md"), 2, u(SCRIPT), strlen(SCRIPT));
    check(page != 0, "web_open of a page view", num(web_now_ms() - t0) + " ms");
    if (!page) return;

    char exe[MAX_PATH];
    GetModuleFileNameA(nullptr, exe, MAX_PATH);
    string picture = pictures + "\\pic.png";
    std::vector<uint8_t> red(64 * 64 * 4);
    for (size_t i = 0; i < red.size(); i += 4) red[i] = 200, red[i + 1] = 30, red[i + 2] = 90, red[i + 3] = 255;
    save_png("pic.png", red, 64, 64);

    std::vector<Event> asked;
    serve = [&](const Event &e) {
        if (e.head.kind == WEB_EV_REQUEST) {
            if (e.text.find("/pic.png") != string::npos) web_respond_file(e.head.id, u(picture), picture.size());
            else if (e.text.find("/none.png") != string::npos) web_respond_file(e.head.id, u("/C:/none.png"), 12);
            else if (e.text.find("/missing.md") != string::npos) web_respond(e.head.id, 404, u(PAGE_CSP), strlen(PAGE_CSP), u("<p>missing"), 10);
            else web_respond(e.head.id, 200, u(PAGE_CSP), strlen(PAGE_CSP), u(PAGE), strlen(PAGE));
        }
        if (e.head.kind == WEB_EV_NAV_ASKED) asked.push_back(e);
    };

    // Loading, scripts and messages
    string url = "md://local/smoke.md";
    Event e;
    t0 = web_now_ms();
    seen.clear();
    web_load_url(page, u(url), url.size());
    check(wait_kind(WEB_EV_PAGE_SAID, 15000, &e) && e.text == R"({"t":"ready","url":"md://local/smoke.md"})", "md:// loads and the page script speaks", num(web_now_ms() - t0) + " ms, " + e.text);
    check(wait_kind(WEB_EV_NAV_FINISHED, 10000), "it finishes");
    string order;
    for (auto k : seen) order += to_string(k) + " ";
    check(asked.empty() && order.find("7 4 8") == 0, "started, request, committed; nobody asked", order);
    string how = value(page, R"((async () => { const r0 = rafCount(); await new Promise(r => setTimeout(r, 200)); b.classList.add("off"); await new Promise(r => setTimeout(r, 250));
        return { visibility: document.visibilityState, focus: document.hasFocus(), pageScriptRan: String(window.pageScriptRan), rafIn200ms: rafCount() - r0,
        transitionDone: getComputedStyle(b).opacity === "0", dpr: devicePixelRatio, size: [innerWidth, innerHeight], bar: innerWidth - document.documentElement.clientWidth } })())");
    note(how);
    check(how.find(R"("visibility":"visible","focus":true,"pageScriptRan":"undefined")") != string::npos && how.find(R"("transitionDone":true,"dpr":2,"size":[900,600],"bar":0)") != string::npos,
          "the page thinks it is shown, at the right size");
    check(value(page, "[pic.naturalWidth, none.naturalWidth, none.complete]") == "[64,0,true]", "a file as an image, and one that is not there", value(page, "[pic.naturalWidth, none.naturalWidth, none.complete]"));
    check(value(page, "typeof rafCount", 0) == "\"undefined\"" && value(page, "typeof rafCount") == "\"function\"", "the worlds are apart");
    string out;
    check(!eval(page, 1, 0, "(() => { throw new Error('no good') })()", &out) && out.find("no good") != string::npos, "an error says so", out);
    check(!eval(page, 1, 0, "Promise.reject(new Error('later'))", &out) && out.find("later") != string::npos, "so does a refused promise", out);
    check(eval(page, 1, 0, "undefined", &out) && out == "null" && eval(page, 0, 1, "document.title = 'raw'; 5", &out) && out == "null", "undefined and raw answer null", out);
    check(value(page, "'\xc5\xbc\xf0\x9f\x98\x80\\n\\ud800'") == "\"\xc5\xbc\xf0\x9f\x98\x80\\n\\ud800\"", "text survives both ways", value(page, "'\xc5\xbc\xf0\x9f\x98\x80\\n\\ud800'"));
    t0 = web_now_ms();
    for (int i = 0; i < 100; i++) value(page, "1");
    note("one web_eval and its answer: " + num((web_now_ms() - t0) / 100) + " ms");

    // Pixels
    value(page, R"((() => { ladder.textContent = ''; for (let i = 0; i < 400; i++) { const d = document.createElement('div'); d.style.background = `rgb(${i >> 8},${i & 255},128)`; ladder.append(d) } })(), 0)");
    string times;
    Frame f;
    for (int i = 0; i < 10; i++) {
        f = snap(page, {0, 0, 0, 0}, 1800);
        times += num(f.info.ms) + " ";
    }
    check(f.rc == 0 && f.info.width == 1800 && f.info.height == 1200 && f.at(1, 1, 0) == 255 && f.at(1, 1, 3) == 255, "web_snapshot", size_of(f) + "; ten: " + times);
    save_png("page.png", f.rgba, f.info.width, f.info.height);
    check(rung(f, 5) == 0 && rung(f, 595) == 59, "every rung is where it belongs", to_string(rung(f, 5)) + ", " + to_string(rung(f, 595)));
    int right = 0;
    times = "";
    for (int i = 1; i <= 20; i++) {
        web_eval(page, 1, 1, u("scrollTo(0, " + to_string(i * 100) + ")"), 17 + to_string(i * 100).size(), ++request);
        f = snap(page);
        times += num(f.info.ms) + " ";
        right += rung(f, 5) == i * 10 && rung(f, 595) == i * 10 + 59;
    }
    check(right == 20, "a snapshot shows the scroll sent right before it", to_string(right) + " of 20; " + times);
    right = 0;
    times = "";
    for (int i = 0; i < 10; i++) {
        Frame strip = snap(page, {0, 100 + i * 10, 900, 60});
        times += num(strip.info.ms) + " ";
        right += strip.rc == 0 && strip.info.width == 1800 && strip.info.height == 120 && rung(strip, 5) == 210 + i && rung(strip, 55) == 215 + i;
        if (!i) note("strip: " + size_of(strip) + ", rungs " + to_string(rung(strip, 5)) + " " + to_string(rung(strip, 55)));
    }
    check(right == 10, "a strip of a scrolled page", to_string(right) + " of 10; " + times);
    check(wait_kind(WEB_EV_PAGE_SAID, 2000, &e) && e.text.find("\"dirt\"") != string::npos, "scrolling tells the page script", e.text);
    check(value(page, "scrollY") == "2000", "snapshots leave the scroll alone", value(page, "scrollY"));
    idle(200);

    // web_peek
    right = 0;
    int shared = 0;
    times = "";
    for (int i = 0; i < 10; i++) {
        string before = "(scrollTo(0, " + to_string(500 + i * 10) + "), scrollY)", after = "(() => { const y = scrollY; scrollTo(0, 2000); return y })()", shm = "tmdr-peek-" + to_string(i);
        WebRect r = {0, 100, 900, 80};
        uint64_t id = ++request;
        web_peek(page, &r, 1800, 20, 120, 0, 0, u(before), before.size(), u(after), after.size(), u(shm), shm.size(), id);
        // Asked in the middle: it must not see the page elsewhere.
        uint64_t mid = ++request;
        web_eval(page, 1, 0, u("scrollY"), 7, mid);
        string between;
        bool came = wait_for([&](const Event &x) {
            if (x.head.kind == WEB_EV_EVALUATED && x.head.id == mid) between = x.text;
            return x.head.kind == WEB_EV_PEEKED && x.head.id == id;
        }, 5000, &e);
        if (between.empty()) wait_for([&](const Event &x) { return x.head.kind == WEB_EV_EVALUATED && x.head.id == mid && (between = x.text, true); }, 2000);
        std::vector<uint64_t> hashes(120), masked(120);
        Frame p;
        p.rgba.resize(1800 * 120 * 4);
        p.info.backing = 2;
        int32_t got = web_peek_take(id, hashes.data(), 120, masked.data(), 120, p.rgba.data(), p.rgba.size(), &p.info);
        HANDLE m = OpenFileMappingA(FILE_MAP_READ, FALSE, shm.c_str());
        void *view = m ? MapViewOfFile(m, FILE_MAP_READ, 0, 0, 0) : nullptr;
        shared += e.head.extra && view && !memcmp(view, p.rgba.data(), p.rgba.size());
        if (view) UnmapViewOfFile(view);
        if (m) CloseHandle(m);
        plat_shm_unlink(u(shm), shm.size());
        string at = to_string(500 + i * 10);
        p.info.backing = 2;
        bool fine = came && e.head.flag && e.text == "[" + at + "," + at + "]" && got == 0 && rung(p, 5) == 62 + i && rung(p, 55) == 67 + i && between == "2000";
        if (!fine) note("peek " + to_string(i) + ": " + e.text + " take " + to_string(got) + " rungs " + to_string(rung(p, 5)) + " " + to_string(rung(p, 55)) + " between " + between);
        right += fine;
        times += num(p.info.ms) + " ";
    }
    check(right == 10, "web_peek shows elsewhere and nothing else sees it", to_string(right) + " of 10; " + times);
    check(shared == 10, "and puts it in shared memory", to_string(shared) + " of 10");

    // Input
    value(page, "scrollTo(0, 0), 0");
    auto spot = [&](const string &id) {
        string xy = value(page, "(() => { const r = " + id + ".getBoundingClientRect(); return (r.x + r.width / 2) * 10000 + Math.round(r.y + r.height / 2) })()");
        double v = atof(xy.c_str());
        return std::pair<double, double>(std::floor(v / 10000), std::fmod(v, 10000));
    };
    auto pointer = [&](uint32_t kind, std::pair<double, double> at, uint32_t clicks = 0) {
        WebPointer p = {kind, 0, clicks, 0, at.first, at.second};
        web_pointer(page, &p);
    };
    auto click = [&](const string &id, uint32_t clicks = 1) {
        auto at = spot(id);
        pointer(WEB_POINTER_MOVE, at);
        pointer(WEB_POINTER_DOWN, at, clicks);
        pointer(WEB_POINTER_UP, at, clicks);
    };
    pointer(WEB_POINTER_MOVE, spot("a"));
    check(value(page, "getComputedStyle(a).color") == "\"rgb(255, 0, 0)\"", "hover, seen by the next script", value(page, "new Promise(r => setTimeout(r, 100)).then(() => getComputedStyle(a).color)"));
    pointer(WEB_POINTER_LEAVE, {0, 0});
    check(value(page, "new Promise(r => setTimeout(r, 100)).then(() => getComputedStyle(a).color)") == "\"rgb(0, 0, 255)\"", "and its end");
    click("field");
    idle(100);
    auto key = [&](uint32_t code, uint32_t mods, const string &text) {
        WebKey k = {WEB_KEY_DOWN, code, mods, 0};
        web_key(page, &k, u(text), text.size());
        k.kind = WEB_KEY_UP;
        web_key(page, &k, u(text), text.size());
    };
    key(57357, 0, "");
    key('x', 1, "X");
    key(57350, 0, "");
    web_insert_text(page, u("\xc3\xa9\xf0\x9f\x98\x80"), 6);
    key(57349, 0, "");
    idle(150);
    check(value(page, "field.value") == "\"abc\xc3\xa9\xf0\x9f\x98\x80\"", "keys and text reach a field", value(page, "field.value"));
    key('a', 4, "a");
    key(127, 0, "");
    idle(150);
    check(value(page, "field.value") == "\"\"", "Ctrl+A and Backspace", value(page, "field.value"));
    value(page, "(globalThis.keys = [], addEventListener('keydown', e => keys.push([e.key, e.keyCode, e.ctrlKey, e.repeat])), field.blur(), 0)");
    key(']', 4, "]");
    key(13, 0, "\r");
    key(57364, 0, "");
    idle(150);
    check(value(page, "keys") == R"([["]",221,true,false],["Enter",13,false,false],["F1",112,false,false]])", "the page sees the keys", value(page, "keys"));

    // Navigation
    asked.clear();
    seen.clear();
    click("a");
    idle(400);
    order = "";
    for (auto k : seen) order += to_string(k) + " ";
    note("a link into the same document: events " + order + (asked.empty() ? "" : "asked " + asked[0].text + " kind " + to_string(asked[0].head.flag)));
    for (auto &a : asked) web_decide(a.head.id, 1);
    check(asked.empty() ? value(page, "location.hash") == "\"#x\"" : wait_kind(WEB_EV_NAV_IN_PAGE, 2000, &e), "it moves in the page", value(page, "location.href"));
    asked.clear();
    click("b2");
    check(wait_kind(WEB_EV_NAV_ASKED, 3000, &e) && e.head.flag == 0 && !e.head.extra && e.text == "md://local/two.md", "a click on a link asks", e.text + " kind " + to_string(e.head.flag));
    web_decide(e.head.id, 0);
    idle(300);
    check(value(page, "location.href") == "\"md://local/smoke.md#x\"", "a refused one changes nothing", value(page, "location.href"));
    click("b2");
    wait_kind(WEB_EV_NAV_ASKED, 3000, &e);
    seen.clear();
    web_decide(e.head.id, 1);
    check(wait_kind(WEB_EV_NAV_COMMITTED, 5000, &e) && e.text == "md://local/two.md" && wait_kind(WEB_EV_NAV_FINISHED, 5000), "an allowed one goes there", e.text);
    click("t");
    check(wait_kind(WEB_EV_NAV_ASKED, 3000, &e) && e.head.extra == 1 && e.text == "https://example.com/", "a link to a new window asks", e.text + " extra " + to_string(e.head.extra));
    web_decide(e.head.id, 0);
    auto history = [&] {
        uint8_t buf[4096];
        int64_t n = web_history(page, buf, sizeof buf);
        return n > 0 ? string((char *)buf, (size_t)n) : to_string(n);
    };
    string h = history();
    note(h);
    check(h == R"({"active":2,"urls":["md://local/smoke.md","md://local/smoke.md#x","md://local/two.md"]})", "web_history");
    asked.clear();
    check(web_go_to(page, 0) == 0 && history().find("\"active\":0") != string::npos && wait_kind(WEB_EV_NAV_COMMITTED, 5000, &e) && e.text == "md://local/smoke.md" && wait_kind(WEB_EV_NAV_FINISHED, 5000), "web_go_to", e.text);
    check(web_go_to(page, 1) == 0 && wait_kind(WEB_EV_NAV_IN_PAGE, 5000, &e) && e.text == "md://local/smoke.md#x", "web_go_to in the document", e.text);
    check(web_go_to(page, 9) == -1, "web_go_to past the end");
    web_reload(page);
    check(wait_kind(WEB_EV_NAV_COMMITTED, 5000, &e) && wait_kind(WEB_EV_NAV_FINISHED, 5000), "web_reload", e.text);
    check(asked.empty(), "none of them asked");
    click("b2");
    check(wait_kind(WEB_EV_NAV_ASKED, 3000, &e), "and a click still asks after them");
    url = "md://local/missing.md";
    seen.clear();
    web_load_url(page, u(url), url.size());
    check(wait_kind(WEB_EV_NAV_FINISHED, 5000), "a page answered with 404 still finishes");
    url = "md://local/smoke.md";
    web_load_url(page, u(url), url.size());
    wait_kind(WEB_EV_NAV_FINISHED, 5000);

    // Looks and size
    web_set_dark(page, 1);
    f = snap(page);
    check(f.at(1, 1, 0) == 13 && f.at(1, 1, 1) == 17, "web_set_dark, in the next snapshot", to_string(f.at(1, 1, 0)));
    save_png("dark.png", f.rgba, f.info.width, f.info.height);
    right = 0;
    string dims;
    for (uint32_t w : {700u, 1100u, 640u, 900u}) {
        WebGeometry g = {w, 500};
        web_resize(page, &g);
        f = snap(page);
        dims += to_string(f.info.width) + "x" + to_string(f.info.height) + " ";
        right += f.info.width == w * 2 && f.info.height == 1000;
    }
    check(right == 4, "a snapshot right after web_resize has the new size", dims);
    check(value(page, "[innerWidth, innerHeight]") == "[900,500]", "and so has the page", value(page, "[innerWidth, innerHeight]"));
    WebGeometry large = {1449, 740};
    web_resize(page, &large);
    times = "";
    for (int i = 0; i < 10; i++) {
        value(page, "document.body.style.paddingTop = '" + to_string(i) + "px', 0");
        f = snap(page);
        times += num(f.info.ms) + " ";
    }
    note("a pane of 2898x1480: " + size_of(f) + "; " + times);

    // The engine
    uint32_t engine = web_open(WEB_ROLE_ENGINE, &size, u("tmdr"), 4, nullptr, 0);
    check(engine != 0, "web_open of the engine's view");
    string html = "<!doctype html><script>globalThis.__tmdr = { got: [], dispatch(e) { this.got.push(...e) } }; globalThis.call = (op, args) => webkit.messageHandlers.call.postMessage({ op, args });"
                  "globalThis.sync = (m) => JSON.parse(prompt('tmdr-sync', JSON.stringify(m)));"
                  "call('hello', [1]).then(v => { globalThis.first = v; call('wrong', []).catch(e => { globalThis.second = String(e); call('done', []) }) })</script>" +
                  string(3000000, ' ');
    string base = "https://engine.tmdr.invalid/";
    auto answers = serve;
    size_t big = 0;
    string finished;
    serve = [&](const Event &x) {
        answers(x);
        if (x.head.kind != WEB_EV_CALL) return;
        if (x.text.find("\"hello\"") != string::npos) web_reply(x.head.id, 1, u("{\"a\":[1,\"\xc3\xa9\"]}"), 14);
        else if (x.text.find("\"wrong\"") != string::npos) web_reply(x.head.id, 0, u("it \"broke\""), 10);
        else if (x.text.find("\"big\"") != string::npos) {
            big = x.text.size();
            string answer = "\"" + string(5000000, 'z') + "\"";
            check(x.head.flag == 1, "a blocking call says so");
            web_reply(x.head.id, 1, u(answer), answer.size());
        } else {
            finished = x.text;
            web_reply(x.head.id, 1, u("7"), 1);
        }
    };
    web_load_html(engine, u(html), html.size(), u(base), base.size());
    check(wait_for([&](const Event &) { return !finished.empty(); }, 15000), "3 MB of HTML at a base URL, and calls that answer", finished);
    check(value(engine, "[first, second, location.href, isSecureContext]", 0) == "[{\"a\":[1,\"\xc3\xa9\"]},\"Error: it \\\"broke\\\"\",\"https://engine.tmdr.invalid/\",true]", "what the promises said", value(engine, "[first, second, location.href, isSecureContext]", 0));
    t0 = web_now_ms();
    string v = value(engine, "(() => { const r = sync({ op: 'big', args: ['x'.repeat(3000000)] }); return [r.ok.length, sync({ op: 'n', args: [] })] })()", 0);
    check(v == "[5000000,{\"ok\":7}]" && big > 3000000, "a blocking call, 3 MB there and 5 MB back", v + ", " + to_string(big) + ", " + num(web_now_ms() - t0) + " ms");
    t0 = web_now_ms();
    value(engine, "(() => { for (let i = 0; i < 100; i++) sync({ op: 'n', args: [] }) })()", 0);
    note("one blocking call: " + num((web_now_ms() - t0) / 100) + " ms");
    web_post(engine, u("[{\"n\":1},{\"n\":2}]"), 17);
    web_post(engine, u("[{\"n\":3}]"), 9);
    check(value(engine, "new Promise(r => setTimeout(r, 50)).then(() => __tmdr.got.map(e => e.n))", 0) == "[1,2,3]", "web_post, in order");
    note("engine: " + value(engine, "({ gpu: !!navigator.gpu, wasm: typeof WebAssembly, hidden: document.hidden, cores: navigator.hardwareConcurrency })", 0));

    // Scripts that die, and closing with a call open
    uint32_t second = web_open(WEB_ROLE_PAGE, &size, u("md"), 2, u(SCRIPT), strlen(SCRIPT));
    url = "edge://crash";
    web_load_url(second, u(url), url.size());
    bool gone = wait_for([&](const Event &x) { return x.head.kind == WEB_EV_PROCESS_GONE && x.head.view == second; }, 10000);
    check(gone, "a renderer that dies is told");
    check(value(page, "1 + 1") == "2", "the other views live on");
    web_close(second);
    serve = answers;
    web_eval(engine, 0, 1, u("sync({ op: 'open' })"), 20, ++request);
    check(wait_kind(WEB_EV_CALL, 3000), "a blocking call is open");
    t0 = web_now_ms();
    web_close(engine);
    web_close(page);
    web_peek_stop();
    check(web_now_ms() - t0 < 2000, "web_close", num(web_now_ms() - t0) + " ms");
    check(!eval(page, 1, 0, "1", &out) && out == "the view is closed", "a closed view says so");
}

// ------------------------------------------------------------------ the console

static string shown(const string &s) {
    string out;
    char b[8];
    for (unsigned char c : s.substr(0, 1500)) {
        if (c >= 32 && c < 127) out += (char)c;
        else if (c == 27) out += "\\e";
        else snprintf(b, sizeof b, "\\x%02x", c), out += b;
    }
    return out;
}

static const char TYPED[] = "ab\x1b[A\x1b[<0;10;5M\xc3\xa9\xf0\x9f\x98\x80\x03\x1b_Gi=31;OK\x1b\\\x1b[6;20;10t|";
static const char QUERY[] = "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c";

// In the pseudoconsole. What it saw goes to `file`: its standard output is the terminal.
static int run_child(const char *file) {
    FILE *out = fopen(file, "wb");
    if (!out) return 1;
    int32_t tty = plat_tty_open();
    PlatWinsize size = {};
    fprintf(out, "open %d isatty %d/%d\n", tty, plat_isatty(tty), plat_isatty(0));
    plat_tty_size(tty, &size);
    fprintf(out, "size %ux%u px %ux%u\n", size.cols, size.rows, size.px_w, size.px_h);
    // What split.blood does to ask a terminal something. The parent answers 7;8;9t.
    uint8_t buf[4096];
    int64_t n = plat_tty_ask(0, 1, u("\x1b[14t"), 5, 't', buf, sizeof buf, 3000);
    fprintf(out, "ask %s\n", shown(string((char *)buf, (size_t)(n > 0 ? n : 0))).c_str());
    fprintf(out, "raw %d\n", plat_tty_raw(tty));
    plat_crash_reset(tty, u("<RESET>"), 7);
    plat_watch_signal(28, 9);
    plat_watch_signal(1, 10);
    plat_watch_signal(2, 11);
    web_watch_fd(tty, 1);
    string q = QUERY;
    plat_write_all(tty, u(q), q.size());
    plat_write_all(tty, u("READY\n"), 6);
    string got;
    double t0 = web_now_ms();
    while (got.find('|') == string::npos && web_now_ms() - t0 < 5000) {
        wait_kind(WEB_EV_FD_READY, 1000);
        while ((n = plat_read(tty, buf, sizeof buf)) > 0) got.append((char *)buf, (size_t)n);
    }
    fprintf(out, "typed %s\n", shown(got).c_str());
    plat_write_all(tty, u("RESIZE\n"), 7);
    Event e;
    bool resized = wait_kind(WEB_EV_SIGNAL, 3000, &e);
    idle(100);
    plat_tty_size(tty, &size);
    fprintf(out, "resized %d token %llu size %ux%u\n", resized, (unsigned long long)e.head.id, size.cols, size.rows);
    // A frame as the runtime sends one where nothing but the console works: 4096-character chunks of base64.
    string frame;
    for (size_t at = 0; at < 8000000; at += 4096) frame += "\x1b_Gm=1;" + string(4096, 'A') + "\x1b\\";
    t0 = web_now_ms();
    plat_write_all(tty, u(frame), frame.size());
    fprintf(out, "wrote %zu bytes in %.0f ms\n", frame.size(), web_now_ms() - t0);
    plat_write_all(tty, u("CLOSE\n"), 6);
    fflush(out);
    bool closed = wait_for([](const Event &x) { return x.head.kind == WEB_EV_SIGNAL && x.head.id == 10; }, 5000);
    t0 = web_now_ms();
    int32_t rc = plat_write_all(tty, u("bye"), 3);
    fprintf(out, "hangup %d, a write then %d in %.0f ms\n", closed, rc, web_now_ms() - t0);
    plat_tty_restore(tty);
    fclose(out);
    TerminateProcess(GetCurrentProcess(), 0);
    return 0;
}

static void run_console(const char *dll) {
    HMODULE m = dll ? LoadLibraryA(dll) : GetModuleHandleW(L"kernel32.dll");
    check(m != nullptr, "the pseudoconsole library", dll ? dll : "Windows' own");
    if (!m) return;
    auto find = [&](const char *name) {
        auto *p = GetProcAddress(m, name);
        return p ? p : GetProcAddress(m, (string("Conpty") + name).c_str());
    };
    auto create = (HRESULT(WINAPI *)(COORD, HANDLE, HANDLE, DWORD, HPCON *))(void *)find("CreatePseudoConsole");
    auto resize = (HRESULT(WINAPI *)(HPCON, COORD))(void *)find("ResizePseudoConsole");
    auto close = (void(WINAPI *)(HPCON))(void *)find("ClosePseudoConsole");
    HANDLE in_read, in_write, out_read, out_write;
    CreatePipe(&in_read, &in_write, nullptr, 0);
    CreatePipe(&out_read, &out_write, nullptr, 0);
    HPCON con = nullptr;
    HRESULT hr = create({100, 30}, in_read, out_write, 0, &con);
    check(SUCCEEDED(hr), "CreatePseudoConsole", to_string(hr));
    CloseHandle(in_read);
    CloseHandle(out_write);

    char temp[MAX_PATH], exe[MAX_PATH];
    GetTempPathA(MAX_PATH, temp);
    GetModuleFileNameA(nullptr, exe, MAX_PATH);
    string said = string(temp) + "tmdr-console-" + to_string(GetCurrentProcessId()) + ".txt";
    string line = string("\"") + exe + "\" child \"" + said + "\"";
    SIZE_T bytes = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
    std::vector<uint8_t> list(bytes);
    STARTUPINFOEXA si = {};
    si.StartupInfo.cb = sizeof si;
    // Else the child gets this process's pipes instead of the console.
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.lpAttributeList = (LPPROC_THREAD_ATTRIBUTE_LIST)list.data();
    InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &bytes);
    UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, con, sizeof con, nullptr, nullptr);
    PROCESS_INFORMATION child = {};
    BOOL ok = CreateProcessA(nullptr, line.data(), nullptr, nullptr, FALSE, EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr, &si.StartupInfo, &child);
    check(ok, "the child starts", to_string(GetLastError()));

    // The terminal's side.
    string out;
    SRWLOCK lock = SRWLOCK_INIT;
    std::thread reader([&] {
        static char buf[65536];
        DWORD n;
        while (ReadFile(out_read, buf, sizeof buf, &n, nullptr) && n) {
            AcquireSRWLockExclusive(&lock);
            out.append(buf, n);
            ReleaseSRWLockExclusive(&lock);
        }
    });
    auto say = [&](const string &s) {
        DWORD n;
        WriteFile(in_write, s.data(), (DWORD)s.size(), &n, nullptr);
    };
    auto until = [&](const string &what, DWORD ms) {
        for (double end = web_now_ms() + ms; web_now_ms() < end; Sleep(5)) {
            AcquireSRWLockShared(&lock);
            bool there = out.find(what) != string::npos;
            ReleaseSRWLockShared(&lock);
            if (there) return true;
        }
        return false;
    };
    // The newer ones ask the terminal who it is before anything else.
    if (until("\x1b[c", 1000)) say("\x1b[?61;4c");
    if (until("\x1b[6n", 200)) say("\x1b[1;1R");
    check(until("\x1b[14t", 4000), "a question of plat_tty_ask reaches the terminal");
    say("\x1b[4;800;1000t");
    check(until("READY", 5000), "the child writes");
    say(TYPED);
    check(until("RESIZE", 6000), "the child read what was typed");
    resize(con, {120, 40});
    bool closing = until("CLOSE", 30000);
    check(closing, "8 MB of chunks go through");
    AcquireSRWLockShared(&lock);
    string all = out;
    ReleaseSRWLockShared(&lock);
    string first = all.substr(0, all.find("RESIZE"));
    note("the terminal got " + to_string(all.size()) + " bytes, first " + shown(first));
    check(all.find("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\") != string::npos, "a Kitty graphics query reaches the terminal as it was");
    size_t chunks = 0;
    string chunk = "\x1b_Gm=1;" + string(4096, 'A') + "\x1b\\";
    for (size_t at = 0; (at = all.find(chunk, at)) != string::npos; at += chunk.size()) chunks++;
    check(chunks == 1954, "and so does every chunk of a frame", to_string(chunks) + " of 1954");
    std::thread closer([&] { close(con); });
    check(WaitForSingleObject(child.hProcess, 10000) == WAIT_OBJECT_0, "the child ends when the terminal closes");
    closer.join();
    CloseHandle(in_write);
    reader.join();
    CloseHandle(out_read);
    CloseHandle(child.hProcess);
    CloseHandle(child.hThread);

    string text;
    if (FILE *f = fopen(said.c_str(), "rb")) {
        char buf[8192];
        text.assign(buf, fread(buf, 1, sizeof buf, f));
        fclose(f);
        DeleteFileA(said.c_str());
    }
    for (size_t at = 0; at < text.size();) {
        size_t end = text.find('\n', at);
        note("child: " + text.substr(at, end - at));
        if (end == string::npos) break;
        at = end + 1;
    }
    auto has = [&](const string &s) { return text.find(s) != string::npos; };
    check(has("isatty 1/1"), "plat_tty_open and plat_isatty");
    check(has("size 100x30 px 0x0"), "plat_tty_size");
    check(has("ask \\e[4;800;1000t"), "plat_tty_ask gets the answer");
    check(has("ab\\e[A\\e[<0;10;5M\\xc3\\xa9\\xf0\\x9f\\x98\\x80\\x03"), "keys, the mouse, text and Ctrl+C come as bytes");
    check(has("\\e[6;20;10t"), "a CSI answer of the terminal comes through");
    printf("%s  a Kitty graphics answer %s this pseudoconsole\n", "info", has("\\e_Gi=31;OK\\e\\") ? "comes through" : "is LOST in");
    check(has("resized 1 token 9 size 120x40"), "a resize is a signal");
    check(has("hangup 1"), "closing is SIGHUP");
}

int main(int argc, char **argv) {
    SetConsoleOutputCP(CP_UTF8);
    string mode = argc > 1 ? argv[1] : "";
    if (mode == "child" && argc > 2) return run_child(argv[2]);
    if (mode == "plat") run_plat();
    else if (mode == "web" && argc > 2) {
        pictures = argv[2];
        run_web();
    } else if (mode == "console") run_console(argc > 2 ? argv[2] : nullptr);
    else return 2;
    printf("%d failed\n", failures);
    fflush(stdout);
    return failures ? 1 : 0;
}
