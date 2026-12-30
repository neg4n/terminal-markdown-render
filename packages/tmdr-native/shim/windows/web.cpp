// web.h on Windows: WebView2 in windows nobody sees.
//
// WebView2's own functions cover views, navigation and custom schemes. The rest goes through the DevTools protocol,
// which the runtime of WebView2 carries: isolated worlds, input without a focused window, the back/forward list and
// pixels of a rectangle. Nothing listens on a port for it.
#include "win.h"

#include <objbase.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <urlmon.h>
#include <wincodec.h>

#include <atomic>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

#include "WebView2.h"

// ------------------------------------------------------------------ COM

template <class T> class Com {
    T *p = nullptr;

public:
    Com() = default;
    Com(T *raw) : p(raw) {
        if (p) p->AddRef();
    }
    Com(const Com &other) : Com(other.p) {}
    Com(Com &&other) noexcept : p(other.p) { other.p = nullptr; }
    Com &operator=(Com other) {
        std::swap(p, other.p);
        return *this;
    }
    ~Com() {
        if (p) p->Release();
    }
    T *get() const { return p; }
    T *operator->() const { return p; }
    explicit operator bool() const { return p != nullptr; }
    T **out() {
        *this = Com();
        return &p;
    }
    template <class U> Com<U> as() const {
        Com<U> u;
        if (p) p->QueryInterface(__uuidof(U), (void **)u.out());
        return u;
    }
};

// A COM object of interface I, whose methods the subclass writes.
template <class I> struct Object : I {
    virtual ~Object() = default;
    ULONG STDMETHODCALLTYPE AddRef() override { return ++count; }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG left = --count;
        if (!left) delete this;
        return left;
    }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override {
        *out = iid == __uuidof(I) || iid == __uuidof(IUnknown) ? this : nullptr;
        if (*out) AddRef();
        return *out ? S_OK : E_NOINTERFACE;
    }

private:
    std::atomic<ULONG> count{0};
};

template <class I, class F, class M> struct Handler;
template <class I, class F, class... A> struct Handler<I, F, HRESULT (STDMETHODCALLTYPE I::*)(A...)> final : Object<I> {
    F f;
    explicit Handler(F body) : f(std::move(body)) {}
    HRESULT STDMETHODCALLTYPE Invoke(A... a) override {
        f(a...);
        return S_OK;
    }
};

// `f` as the callback interface I.
template <class I, class F> static Com<I> on(F f) { return Com<I>(new Handler<I, F, decltype(&I::Invoke)>(std::move(f))); }

// A string a COM method allocated.
struct Text {
    LPWSTR p = nullptr;
    ~Text() { CoTaskMemFree(p); }
    LPWSTR *out() { return &p; }
    std::string utf8() const { return p ? win_utf8(p, wcslen(p)) : std::string(); }
};

static std::wstring wide(const std::string &s) { return win_wide(s.data(), s.size()); }
static std::string str_of(const uint8_t *p, size_t n) { return n ? std::string((const char *)p, n) : std::string(); }

// ------------------------------------------------------------------ JSON

static std::string quoted(const std::string &s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') out += '\\';
        if (c < 0x20) {
            char code[8];
            snprintf(code, sizeof code, "\\u%04x", c);
            out += code;
        } else out += (char)c;
    }
    return out + "\"";
}

struct Json {
    enum Kind { Null, Bool, Number, String, List, Map } kind = Null;
    double number = 0;  // a bool is 0 or 1
    std::string text;
    std::vector<std::pair<std::string, Json>> kids;  // a list's have no names

    const Json &operator[](const char *name) const {
        static const Json none;
        for (auto &k : kids) {
            if (k.first == name) return k.second;
        }
        return none;
    }
};

// Reads what WebView2 and the runtime write, which is always well-formed.
class JsonReader {
    const char *p, *end;

    void space() {
        while (p < end && (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t')) p++;
    }
    bool take(char c) {
        space();
        if (p < end && *p == c) return p++, true;
        return false;
    }
    wchar_t hex() {
        unsigned v = 0;
        for (int i = 0; i < 4 && p < end; i++, p++) v = v * 16 + (unsigned)(*p <= '9' ? *p - '0' : (*p | 32) - 'a' + 10);
        return (wchar_t)v;
    }
    std::string string() {
        std::string out;
        while (p < end && *p != '"') {
            if (*p != '\\') {
                out += *p++;
                continue;
            }
            char c = ++p < end ? *p++ : 0;
            if (c == 'u') {
                wchar_t pair[2] = {hex(), 0};
                bool two = pair[0] >= 0xD800 && pair[0] < 0xDC00 && end - p >= 6 && p[0] == '\\' && p[1] == 'u';
                if (two) {
                    p += 2;
                    pair[1] = hex();
                }
                out += win_utf8(pair, two ? 2 : 1);
            } else out += c == 'n' ? '\n' : c == 't' ? '\t' : c == 'r' ? '\r' : c == 'b' ? '\b' : c == 'f' ? '\f' : c;
        }
        if (p < end) p++;
        return out;
    }

public:
    explicit JsonReader(const std::string &s) : p(s.data()), end(s.data() + s.size()) {}

    Json value() {
        Json j;
        if (take('"')) {
            j.kind = Json::String;
            j.text = string();
        } else if (take('{')) {
            j.kind = Json::Map;
            while (take('"')) {
                std::string name = string();
                take(':');
                j.kids.emplace_back(std::move(name), value());
                take(',');
            }
            take('}');
        } else if (take('[')) {
            j.kind = Json::List;
            while (space(), p < end && *p != ']') {
                j.kids.emplace_back(std::string(), value());
                take(',');
            }
            take(']');
        } else {
            std::string word;
            while (p < end && !strchr(",]} \n\r\t", *p)) word += *p++;
            if (word == "true" || word == "false") {
                j.kind = Json::Bool;
                j.number = word == "true";
            } else if (!word.empty() && word != "null") {
                j.kind = Json::Number;
                j.number = strtod(word.c_str(), nullptr);
            } else if (word.empty() && p < end) p++;  // not JSON: move on, so that it ends
        }
        return j;
    }
};

static Json json_of(const wchar_t *text) { return text ? JsonReader(win_utf8(text, wcslen(text))).value() : Json(); }

// ------------------------------------------------------------------ views

struct View {
    uint32_t vid = 0, role = 0;
    HWND window = nullptr;
    Com<ICoreWebView2Controller> controller;
    Com<ICoreWebView2> web;
    double scale = 1;
    WebGeometry size = {};
    std::string frame;        // the main frame's id
    std::string world;        // the unique id of the isolated world of the document it shows, or empty
    std::string html, base;   // what web_load_html gave, answered at `base`
    uint32_t expect = 0;      // navigations started here, allowed without asking
    std::map<uint64_t, bool> refused;  // navigations stopped to ask about them
    bool error_page = false;
    int32_t pending = -1;     // the history index of a move not yet committed
    bool idle = true;         // no web_peek is between its scripts
    std::deque<std::function<void()>> held;  // what came for the page meanwhile
    std::vector<Com<ICoreWebView2DevToolsProtocolEventReceiver>> receivers;
};

// What waits for an answer of the runtime's, by its id.
struct Call {
    uint32_t vid;
    std::string js_id;  // of a promise in the page
    Com<ICoreWebView2ScriptDialogOpeningEventArgs> dialog;
    Com<ICoreWebView2Deferral> deferral;
};
struct Task {
    uint32_t vid;
    Com<ICoreWebView2WebResourceRequestedEventArgs> args;
    Com<ICoreWebView2Deferral> deferral;
};
struct Nav {
    uint32_t vid;
    std::string url;
    uint32_t kind;
};

static Com<ICoreWebView2Environment> environment;
static std::map<uint32_t, std::unique_ptr<View>> views;
static std::map<uint64_t, Call> calls;
static std::map<uint64_t, Task> tasks;
static std::map<uint64_t, Nav> navs;
static uint32_t next_view = 1;
static uint64_t next_id = 1;
static double view_scale = 1;

static View *view_of(uint32_t vid) {
    auto at = views.find(vid);
    return at == views.end() ? nullptr : at->second.get();
}

template <class T> static bool take(std::map<uint64_t, T> &from, uint64_t id, T *out) {
    auto at = from.find(id);
    if (at == from.end()) return false;
    *out = std::move(at->second);
    from.erase(at);
    return true;
}

static void push_str(uint32_t kind, uint32_t view, uint64_t id, uint32_t flag, uint32_t extra, const std::string &s) {
    web_push_event(kind, view, id, flag, extra, s.data(), s.size());
}

// ------------------------------------------------------------------ the DevTools protocol

using Answer = std::function<void(bool ok, const wchar_t *json)>;

static void cdp(View *v, const wchar_t *method, const std::string &args, Answer then = nullptr) {
    Com<ICoreWebView2CallDevToolsProtocolMethodCompletedHandler> done;
    if (then) done = on<ICoreWebView2CallDevToolsProtocolMethodCompletedHandler>([then](HRESULT hr, LPCWSTR json) { then(SUCCEEDED(hr), json); });
    HRESULT hr = v->web->CallDevToolsProtocolMethod(method, wide(args).c_str(), done.get());
    if (FAILED(hr) && then) then(false, nullptr);
}

// Waits for the answer. The callbacks that run meanwhile only queue events.
static bool cdp_now(View *v, const wchar_t *method, const std::string &args, Json *out, uint32_t timeout_ms = 5000) {
    // On the heap: an answer that comes after the time is up still writes to it.
    struct Result {
        bool done = false, ok = false;
        Json json;
    };
    auto r = std::make_shared<Result>();
    cdp(v, method, args, [r](bool ok, const wchar_t *json) {
        r->ok = ok;
        r->json = json_of(json);
        r->done = true;
    });
    if (!win_run_until(r->done, timeout_ms) || !r->ok) return false;
    if (out) *out = std::move(r->json);
    return true;
}

static void listen(View *v, const wchar_t *event, std::function<void(View *, const Json &)> then) {
    Com<ICoreWebView2DevToolsProtocolEventReceiver> receiver;
    if (FAILED(v->web->GetDevToolsProtocolEventReceiver(event, receiver.out()))) return;
    EventRegistrationToken token;
    uint32_t vid = v->vid;
    receiver->add_DevToolsProtocolEventReceived(
        on<ICoreWebView2DevToolsProtocolEventReceivedEventHandler>([vid, then](ICoreWebView2 *, ICoreWebView2DevToolsProtocolEventReceivedEventArgs *args) {
            Text json;
            args->get_ParameterObjectAsJson(json.out());
            if (View *view = view_of(vid)) then(view, json_of(json.p));
        }).get(),
        &token);
    v->receivers.push_back(receiver);
}

// Does something to the page, after a web_peek under way.
static void act(View *v, std::function<void()> what) {
    if (v->idle) what();
    else v->held.push_back(std::move(what));
}

static void let_go(View *v) {
    v->idle = true;
    while (v->idle && !v->held.empty()) {
        auto what = std::move(v->held.front());
        v->held.pop_front();
        what();
    }
}

// ------------------------------------------------------------------ starting

// Changes to these need a new folder name in profile_folder: two processes share a browser only with equal options.
static const wchar_t *const SCHEMES[] = {L"md", L"tmdr"};
static const wchar_t ARGUMENTS[] = L"--disable-features=CalculateNativeWinOcclusion,msSmartScreenProtection --disable-background-timer-throttling "
                                   L"--disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

// The oldest runtime with every interface used here. An older one does not start.
static const wchar_t OLDEST_RUNTIME[] = L"120.0.2210.55";

static HRESULT text_out(const wchar_t *s, LPWSTR *out) {
    size_t bytes = (wcslen(s) + 1) * sizeof(wchar_t);
    *out = (LPWSTR)CoTaskMemAlloc(bytes);
    if (!*out) return E_OUTOFMEMORY;
    memcpy(*out, s, bytes);
    return S_OK;
}

struct Scheme final : Object<ICoreWebView2CustomSchemeRegistration> {
    const wchar_t *name;
    explicit Scheme(const wchar_t *scheme) : name(scheme) {}
    HRESULT STDMETHODCALLTYPE get_SchemeName(LPWSTR *out) override { return text_out(name, out); }
    HRESULT STDMETHODCALLTYPE get_TreatAsSecure(BOOL *out) override { return *out = TRUE, S_OK; }
    HRESULT STDMETHODCALLTYPE put_TreatAsSecure(BOOL) override { return E_NOTIMPL; }
    // Only pages of the scheme itself may ask for it.
    HRESULT STDMETHODCALLTYPE GetAllowedOrigins(UINT32 *count, LPWSTR **out) override { return *count = 0, *out = nullptr, S_OK; }
    HRESULT STDMETHODCALLTYPE SetAllowedOrigins(UINT32, LPCWSTR *) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE get_HasAuthorityComponent(BOOL *out) override { return *out = TRUE, S_OK; }
    HRESULT STDMETHODCALLTYPE put_HasAuthorityComponent(BOOL) override { return E_NOTIMPL; }
};

struct Options final : Object<ICoreWebView2EnvironmentOptions> {
    // The custom schemes are another interface of the same object.
    struct Schemes final : ICoreWebView2EnvironmentOptions4 {
        Options *owner;
        explicit Schemes(Options *o) : owner(o) {}
        ULONG STDMETHODCALLTYPE AddRef() override { return owner->AddRef(); }
        ULONG STDMETHODCALLTYPE Release() override { return owner->Release(); }
        HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override { return owner->QueryInterface(iid, out); }
        HRESULT STDMETHODCALLTYPE GetCustomSchemeRegistrations(UINT32 *count, ICoreWebView2CustomSchemeRegistration ***out) override {
            *count = ARRAYSIZE(SCHEMES);
            *out = (ICoreWebView2CustomSchemeRegistration **)CoTaskMemAlloc(sizeof(void *) * *count);
            if (!*out) return E_OUTOFMEMORY;
            for (UINT32 i = 0; i < *count; i++) {
                (*out)[i] = new Scheme(SCHEMES[i]);
                (*out)[i]->AddRef();
            }
            return S_OK;
        }
        HRESULT STDMETHODCALLTYPE SetCustomSchemeRegistrations(UINT32, ICoreWebView2CustomSchemeRegistration **) override { return E_NOTIMPL; }
    } schemes{this};

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override {
        if (iid != __uuidof(ICoreWebView2EnvironmentOptions4)) return Object::QueryInterface(iid, out);
        *out = static_cast<ICoreWebView2EnvironmentOptions4 *>(&schemes);
        AddRef();
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE get_AdditionalBrowserArguments(LPWSTR *out) override { return text_out(ARGUMENTS, out); }
    HRESULT STDMETHODCALLTYPE put_AdditionalBrowserArguments(LPCWSTR) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE get_Language(LPWSTR *out) override { return *out = nullptr, S_OK; }
    HRESULT STDMETHODCALLTYPE put_Language(LPCWSTR) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE get_TargetCompatibleBrowserVersion(LPWSTR *out) override { return text_out(OLDEST_RUNTIME, out); }
    HRESULT STDMETHODCALLTYPE put_TargetCompatibleBrowserVersion(LPCWSTR) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE get_AllowSingleSignOnUsingOSPrimaryAccount(BOOL *out) override { return *out = FALSE, S_OK; }
    HRESULT STDMETHODCALLTYPE put_AllowSingleSignOnUsingOSPrimaryAccount(BOOL) override { return E_NOTIMPL; }
};

// The browser needs a folder of its own. Views are private, so it holds no page's data.
static std::wstring profile_folder() {
    PWSTR local = nullptr;
    std::wstring out;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &local))) out = std::wstring(local) + L"\\terminal-markdown-render\\webview2-1";
    CoTaskMemFree(local);
    return out;
}

static bool make_environment() {
    struct Result {
        bool done = false;
        Com<ICoreWebView2Environment> made;
    };
    auto r = std::make_shared<Result>();
    Com<ICoreWebView2EnvironmentOptions> options(new Options());
    HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
        nullptr, profile_folder().c_str(), options.get(),
        on<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([r](HRESULT, ICoreWebView2Environment *made) {
            r->made = Com<ICoreWebView2Environment>(made);
            r->done = true;
        }).get());
    if (FAILED(hr) || !win_run_until(r->done, 30000)) return false;
    environment = r->made;
    return (bool)environment;
}

int32_t web_start(void) {
    HRESULT hr = OleInitialize(nullptr);
    if (FAILED(hr)) return -2;
    WNDCLASSW c = {};
    c.lpfnWndProc = DefWindowProcW;
    c.hInstance = GetModuleHandleW(nullptr);
    c.lpszClassName = L"tmdr";
    RegisterClassW(&c);
    // -3: the WebView2 runtime is not installed.
    Text version;
    if (FAILED(GetAvailableCoreWebView2BrowserVersionString(nullptr, version.out())) || !version.p) return -3;
    return make_environment() ? 0 : -2;
}

// ------------------------------------------------------------------ messages of the pages

// What WebKit gives the engine: messageHandlers.call, whose postMessage answers a promise.
static const wchar_t ENGINE_PRELUDE[] = LR"js((() => {
  if (window !== top) return;
  const host = chrome.webview, waiting = new Map();
  let next = 1;
  host.addEventListener("message", (e) => {
    const m = e.data;
    if (m.events) return void (globalThis.__tmdr && __tmdr.dispatch(m.events));
    const [resolve, reject] = waiting.get(m.id) ?? [];
    waiting.delete(m.id);
    if (resolve) m.ok ? resolve(m.value) : reject(new Error(m.value));
  });
  window.webkit = { messageHandlers: { call: { postMessage: (m) => new Promise((resolve, reject) => {
    waiting.set(next, [resolve, reject]);
    host.postMessage([next++, m]);
  }) } } };
})())js";

// The same for the page script in its isolated world, which runs when the document is parsed.
static std::string page_script(const std::string &script) {
    return "if (window === top) {\n"
           "window.webkit = { messageHandlers: { tmdr: { postMessage: (m) => tmdrSaid(JSON.stringify(m) ?? 'null') } } };\n"
           "const run = () => {\n" + script + "\n};\n"
           "if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true }); else run();\n}";
}

static void on_message(View *v, ICoreWebView2WebMessageReceivedEventArgs *args) {
    // [id, message]
    Text json;
    if (FAILED(args->get_WebMessageAsJson(json.out()))) return;
    std::string text = json.utf8();
    size_t comma = text.find(',');
    if (comma == std::string::npos || text.size() < comma + 2) return;
    uint64_t id = next_id++;
    calls[id] = Call{v->vid, text.substr(1, comma - 1), {}, {}};
    push_str(WEB_EV_CALL, v->vid, id, 0, 0, text.substr(comma + 1, text.size() - comma - 2));
}

static void on_dialog(View *v, ICoreWebView2ScriptDialogOpeningEventArgs *args) {
    COREWEBVIEW2_SCRIPT_DIALOG_KIND kind;
    Text message, value;
    args->get_Kind(&kind);
    args->get_Message(message.out());
    args->get_DefaultText(value.out());
    if (kind != COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT || !message.p || wcscmp(message.p, L"tmdr-sync") != 0) return;
    Call c{v->vid, {}, Com<ICoreWebView2ScriptDialogOpeningEventArgs>(args), {}};
    if (FAILED(args->GetDeferral(c.deferral.out()))) return;
    uint64_t id = next_id++;
    calls[id] = std::move(c);
    push_str(WEB_EV_CALL, v->vid, id, 1, 0, value.utf8());
}

void web_reply(uint64_t call, uint32_t ok, const uint8_t *json, size_t len) {
    Call c;
    if (!take(calls, call, &c)) return;
    std::string text = str_of(json, len);
    if (c.dialog) {
        std::string answer = ok ? "{\"ok\":" + (len ? text : "null") + "}" : "{\"err\":" + quoted(text) + "}";
        c.dialog->put_ResultText(wide(answer).c_str());
        c.dialog->Accept();
        c.deferral->Complete();
        return;
    }
    View *v = view_of(c.vid);
    if (!v) return;
    std::string value = ok ? (len ? text : "null") : quoted(len ? text : "failed");
    v->web->PostWebMessageAsJson(wide("{\"id\":" + c.js_id + ",\"ok\":" + (ok ? "true" : "false") + ",\"value\":" + value + "}").c_str());
}

void web_post(uint32_t vid, const uint8_t *events_json, size_t len) {
    View *v = view_of(vid);
    if (!v) return;
    std::string events = str_of(events_json, len);
    // The same way as the replies, so that both come in the order they were sent.
    if (v->role != WEB_ROLE_PAGE) v->web->PostWebMessageAsJson(wide("{\"events\":" + events + "}").c_str());
    else v->web->ExecuteScript(wide("globalThis.__tmdr && __tmdr.dispatch(" + events + ");void 0").c_str(), nullptr);
}

// ------------------------------------------------------------------ scheme tasks

static Com<IStream> stream_of(const void *data, size_t len) {
    IStream *s = SHCreateMemStream((const BYTE *)data, (UINT)len);
    Com<IStream> out(s);
    if (s) s->Release();
    return out;
}

// A file as WebView2 reads it. It goes on reading while an editor replaces or removes the file.
struct FileStream final : Object<IStream> {
    HANDLE file;
    explicit FileStream(HANDLE f) : file(f) {}
    ~FileStream() override { CloseHandle(file); }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override {
        if (iid != __uuidof(ISequentialStream)) return Object::QueryInterface(iid, out);
        AddRef();
        *out = static_cast<ISequentialStream *>(this);
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Read(void *buf, ULONG want, ULONG *got) override {
        DWORD n = 0;
        BOOL ok = ReadFile(file, buf, want, &n, nullptr);
        if (got) *got = n;
        return !ok ? HRESULT_FROM_WIN32(GetLastError()) : n < want ? S_FALSE : S_OK;
    }
    HRESULT STDMETHODCALLTYPE Seek(LARGE_INTEGER by, DWORD origin, ULARGE_INTEGER *at) override {
        LARGE_INTEGER now;
        if (!SetFilePointerEx(file, by, &now, origin)) return HRESULT_FROM_WIN32(GetLastError());
        if (at) at->QuadPart = (ULONGLONG)now.QuadPart;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Stat(STATSTG *out, DWORD) override {
        LARGE_INTEGER size;
        if (!GetFileSizeEx(file, &size)) return HRESULT_FROM_WIN32(GetLastError());
        *out = {};
        out->type = STGTY_STREAM;
        out->cbSize.QuadPart = (ULONGLONG)size.QuadPart;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Write(const void *, ULONG, ULONG *) override { return STG_E_ACCESSDENIED; }
    HRESULT STDMETHODCALLTYPE SetSize(ULARGE_INTEGER) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE CopyTo(IStream *, ULARGE_INTEGER, ULARGE_INTEGER *, ULARGE_INTEGER *) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE Commit(DWORD) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE Revert() override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE LockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE UnlockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE Clone(IStream **) override { return E_NOTIMPL; }
};

static void respond(ICoreWebView2WebResourceRequestedEventArgs *args, uint32_t status, const std::string &headers, IStream *body) {
    Com<ICoreWebView2WebResourceResponse> response;
    HRESULT hr = environment->CreateWebResourceResponse(body, (int)status, status < 400 ? L"OK" : L"Not Found", wide(headers).c_str(), response.out());
    if (SUCCEEDED(hr)) args->put_Response(response.get());
}

static void on_request(View *v, ICoreWebView2WebResourceRequestedEventArgs *args) {
    Com<ICoreWebView2WebResourceRequest> request;
    Text uri;
    args->get_Request(request.out());
    request->get_Uri(uri.out());
    std::string url = uri.utf8();
    if (!v->base.empty() && url == v->base) {
        respond(args, 200, "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store", stream_of(v->html.data(), v->html.size()).get());
        return;
    }
    Task t{v->vid, Com<ICoreWebView2WebResourceRequestedEventArgs>(args), {}};
    if (FAILED(args->GetDeferral(t.deferral.out()))) return;
    uint64_t id = next_id++;
    tasks[id] = std::move(t);
    push_str(WEB_EV_REQUEST, v->vid, id, 0, 0, url);
}

void web_respond(uint64_t task, uint32_t status, const uint8_t *headers_json, size_t headers_len, const uint8_t *body, size_t body_len) {
    Task t;
    if (!take(tasks, task, &t)) return;
    std::string json = str_of(headers_json, headers_len), headers;
    for (auto &h : JsonReader(json).value().kids) {
        if (!headers.empty()) headers += "\r\n";
        headers += h.first + ": " + h.second.text;
    }
    respond(t.args.get(), status, headers, stream_of(body, body_len).get());
    t.deferral->Complete();
}

static std::string mime_of(const std::wstring &path, HANDLE file) {
    static const wchar_t *const known[][2] = {{L".png", L"image/png"},   {L".jpg", L"image/jpeg"},    {L".jpeg", L"image/jpeg"},
                                              {L".gif", L"image/gif"},   {L".svg", L"image/svg+xml"}, {L".webp", L"image/webp"},
                                              {L".avif", L"image/avif"}, {L".mp4", L"video/mp4"},     {L".webm", L"video/webm"}};
    size_t dot = path.find_last_of(L'.');
    for (auto &k : known) {
        if (dot != std::wstring::npos && !_wcsicmp(path.c_str() + dot, k[0])) return win_utf8(k[1], wcslen(k[1]));
    }
    BYTE start[256];
    DWORD got = 0;
    ReadFile(file, start, sizeof start, &got, nullptr);
    SetFilePointer(file, 0, nullptr, FILE_BEGIN);
    LPWSTR type = nullptr;
    std::string out = "application/octet-stream";
    if (SUCCEEDED(FindMimeFromData(nullptr, path.c_str(), start, got, nullptr, 0, &type, 0)) && type) out = win_utf8(type, wcslen(type));
    CoTaskMemFree(type);
    return out;
}

void web_respond_file(uint64_t task, const uint8_t *path, size_t path_len) {
    Task t;
    if (!take(tasks, task, &t)) return;
    std::wstring p = win_native(path, path_len);
    HANDLE file = p.empty() ? INVALID_HANDLE_VALUE
                            : CreateFileW(p.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    // A folder does not open like this. A pipe or a device does.
    if (file != INVALID_HANDLE_VALUE && GetFileType(file) != FILE_TYPE_DISK) {
        CloseHandle(file);
        file = INVALID_HANDLE_VALUE;
    }
    if (file != INVALID_HANDLE_VALUE) {
        std::string mime = mime_of(p, file);
        respond(t.args.get(), 200, "Content-Type: " + mime + "\r\nCache-Control: no-store", Com<IStream>(new FileStream(file)).get());
    } else respond(t.args.get(), 404, "Content-Type: text/plain; charset=utf-8", nullptr);
    t.deferral->Complete();
}

// ------------------------------------------------------------------ navigation

static void on_nav_starting(View *v, ICoreWebView2NavigationStartingEventArgs *args) {
    Text uri;
    BOOL by_person = FALSE;
    UINT64 nav = 0;
    args->get_Uri(uri.out());
    args->get_IsUserInitiated(&by_person);
    args->get_NavigationId(&nav);
    COREWEBVIEW2_NAVIGATION_KIND how = COREWEBVIEW2_NAVIGATION_KIND_NEW_DOCUMENT;
    if (auto more = Com<ICoreWebView2NavigationStartingEventArgs>(args).as<ICoreWebView2NavigationStartingEventArgs3>()) more->get_NavigationKind(&how);
    uint32_t kind = how == COREWEBVIEW2_NAVIGATION_KIND_RELOAD ? 2 : how == COREWEBVIEW2_NAVIGATION_KIND_BACK_OR_FORWARD ? 1 : by_person ? 0 : 3;
    v->error_page = false;
    // A link the person clicked is never one of those, whatever the count says.
    if (v->role != WEB_ROLE_PAGE || (v->expect > 0 && kind != 0)) {
        if (v->expect) v->expect--;
        web_push_event(WEB_EV_NAV_STARTED, v->vid, 0, 0, 0, nullptr, 0);
        return;
    }
    // WebView2 wants the answer at once. So the navigation ends here, and web_decide starts it again.
    args->put_Cancel(TRUE);
    v->refused[nav] = true;
    uint64_t id = next_id++;
    navs[id] = Nav{v->vid, uri.utf8(), kind};
    push_str(WEB_EV_NAV_ASKED, v->vid, id, kind, 0, navs[id].url);
}

static void on_new_window(View *v, ICoreWebView2NewWindowRequestedEventArgs *args) {
    args->put_Handled(TRUE);
    Text uri;
    args->get_Uri(uri.out());
    uint64_t id = next_id++;
    navs[id] = Nav{v->vid, uri.utf8(), 0};
    push_str(WEB_EV_NAV_ASKED, v->vid, id, 0, 1, navs[id].url);
}

void web_decide(uint64_t nav, uint32_t allow) {
    Nav n;
    if (!take(navs, nav, &n) || !allow) return;
    View *v = view_of(n.vid);
    if (!v) return;
    v->expect++;
    HRESULT hr = n.kind == 2 ? v->web->Reload() : v->web->Navigate(wide(n.url).c_str());
    if (FAILED(hr)) v->expect--;
}

static std::string source_of(View *v) {
    Text url;
    v->web->get_Source(url.out());
    return url.utf8();
}

static void on_content(View *v, ICoreWebView2ContentLoadingEventArgs *args) {
    BOOL error = FALSE;
    args->get_IsErrorPage(&error);
    v->error_page = error;
    v->pending = -1;
    if (!error) push_str(WEB_EV_NAV_COMMITTED, v->vid, 0, 0, 0, source_of(v));
}

static void on_source(View *v, ICoreWebView2SourceChangedEventArgs *args) {
    BOOL fresh = FALSE;
    args->get_IsNewDocument(&fresh);
    if (fresh || v->role != WEB_ROLE_PAGE) return;
    // A move through the history that stays in the document asks nothing.
    if (v->pending >= 0 && v->expect) v->expect--;
    v->pending = -1;
    push_str(WEB_EV_NAV_IN_PAGE, v->vid, 0, 0, 0, source_of(v));
}

static void on_nav_completed(View *v, ICoreWebView2NavigationCompletedEventArgs *args) {
    UINT64 nav = 0;
    BOOL ok = FALSE;
    COREWEBVIEW2_WEB_ERROR_STATUS why = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
    args->get_NavigationId(&nav);
    args->get_IsSuccess(&ok);
    args->get_WebErrorStatus(&why);
    if (v->refused.erase(nav)) return;
    // An answer of 404 is no success, but the page came.
    bool shown = ok || (!v->error_page && why == COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN);
    if (shown) web_push_event(WEB_EV_NAV_FINISHED, v->vid, 0, 0, 0, nullptr, 0);
    else {
        v->pending = -1;
        push_str(WEB_EV_NAV_FAILED, v->vid, 0, 0, 0, source_of(v));
    }
}

static void on_process_failed(View *v, ICoreWebView2ProcessFailedEventArgs *args) {
    COREWEBVIEW2_PROCESS_FAILED_KIND kind;
    args->get_ProcessFailedKind(&kind);
    if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) environment = Com<ICoreWebView2Environment>();
    else if (kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) return;
    v->idle = true;
    v->held.clear();
    web_push_event(WEB_EV_PROCESS_GONE, v->vid, 0, 0, 0, nullptr, 0);
}

// ------------------------------------------------------------------ opening and closing

void web_set_scale(double scale) { view_scale = scale > 0 ? scale : 1; }

static Com<ICoreWebView2Controller> make_controller(HWND window) {
    struct Result {
        bool done = false;
        Com<ICoreWebView2Controller> made;
    };
    auto r = std::make_shared<Result>();
    auto done = on<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>([r](HRESULT, ICoreWebView2Controller *made) {
        r->made = Com<ICoreWebView2Controller>(made);
        r->done = true;
    });
    auto env = environment.as<ICoreWebView2Environment10>();
    Com<ICoreWebView2ControllerOptions> options;
    if (!env || FAILED(env->CreateCoreWebView2ControllerOptions(options.out()))) return {};
    options->put_IsInPrivateModeEnabled(TRUE);
    if (FAILED(env->CreateCoreWebView2ControllerWithOptions(window, options.get(), done.get()))) return {};
    win_run_until(r->done, 30000);
    return r->made;
}

static void set_up(View *v) {
    Com<ICoreWebView2Settings> settings;
    v->web->get_Settings(settings.out());
    settings->put_AreDefaultScriptDialogsEnabled(FALSE);
    settings->put_AreDefaultContextMenusEnabled(FALSE);
    settings->put_IsStatusBarEnabled(FALSE);
    settings->put_IsZoomControlEnabled(FALSE);
    settings->put_IsWebMessageEnabled(v->role != WEB_ROLE_PAGE);
    settings->put_AreHostObjectsAllowed(FALSE);
    if (auto more = settings.as<ICoreWebView2Settings3>()) more->put_AreBrowserAcceleratorKeysEnabled(FALSE);

    uint32_t vid = v->vid;
    EventRegistrationToken token;
    ICoreWebView2 *w = v->web.get();
#define TMDR_ON(event, handler, args_type, call)                                    \
    w->add_##event(on<handler>([vid](ICoreWebView2 *, args_type *args) {            \
                       if (View *view = view_of(vid)) call(view, args);             \
                   }).get(),                                                        \
                   &token)
    TMDR_ON(NavigationStarting, ICoreWebView2NavigationStartingEventHandler, ICoreWebView2NavigationStartingEventArgs, on_nav_starting);
    TMDR_ON(ContentLoading, ICoreWebView2ContentLoadingEventHandler, ICoreWebView2ContentLoadingEventArgs, on_content);
    TMDR_ON(SourceChanged, ICoreWebView2SourceChangedEventHandler, ICoreWebView2SourceChangedEventArgs, on_source);
    TMDR_ON(NavigationCompleted, ICoreWebView2NavigationCompletedEventHandler, ICoreWebView2NavigationCompletedEventArgs, on_nav_completed);
    TMDR_ON(NewWindowRequested, ICoreWebView2NewWindowRequestedEventHandler, ICoreWebView2NewWindowRequestedEventArgs, on_new_window);
    TMDR_ON(ProcessFailed, ICoreWebView2ProcessFailedEventHandler, ICoreWebView2ProcessFailedEventArgs, on_process_failed);
    TMDR_ON(ScriptDialogOpening, ICoreWebView2ScriptDialogOpeningEventHandler, ICoreWebView2ScriptDialogOpeningEventArgs, on_dialog);
    TMDR_ON(WebMessageReceived, ICoreWebView2WebMessageReceivedEventHandler, ICoreWebView2WebMessageReceivedEventArgs, on_message);
    TMDR_ON(WebResourceRequested, ICoreWebView2WebResourceRequestedEventHandler, ICoreWebView2WebResourceRequestedEventArgs, on_request);
#undef TMDR_ON
    w->add_PermissionRequested(on<ICoreWebView2PermissionRequestedEventHandler>([](ICoreWebView2 *, ICoreWebView2PermissionRequestedEventArgs *args) {
                                   args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
                               }).get(),
                               &token);
    if (auto more = v->web.as<ICoreWebView2_4>()) {
        more->add_DownloadStarting(on<ICoreWebView2DownloadStartingEventHandler>([](ICoreWebView2 *, ICoreWebView2DownloadStartingEventArgs *args) {
                                       args->put_Cancel(TRUE);
                                   }).get(),
                                   &token);
    }
    for (auto *scheme : SCHEMES) w->AddWebResourceRequestedFilter((std::wstring(scheme) + L":*").c_str(), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
}

static bool set_up_page(View *v, const std::string &script) {
    listen(v, L"Runtime.executionContextCreated", [](View *view, const Json &j) {
        const Json &c = j["context"];
        if (c["name"].text == "tmdr" && c["auxData"]["frameId"].text == view->frame) view->world = c["uniqueId"].text;
    });
    listen(v, L"Runtime.executionContextDestroyed", [](View *view, const Json &j) {
        if (j["executionContextUniqueId"].text == view->world) view->world.clear();
    });
    listen(v, L"Runtime.executionContextsCleared", [](View *view, const Json &) { view->world.clear(); });
    listen(v, L"Runtime.bindingCalled", [](View *view, const Json &j) {
        if (j["name"].text == "tmdrSaid") push_str(WEB_EV_PAGE_SAID, view->vid, 0, 0, 0, j["payload"].text);
    });
    Json tree;
    if (!cdp_now(v, L"Page.enable", "{}", nullptr) || !cdp_now(v, L"Page.getFrameTree", "{}", &tree)) return false;
    v->frame = tree["frameTree"]["frame"]["id"].text;
    cdp(v, L"Runtime.enable", "{}");
    cdp(v, L"Runtime.addBinding", R"({"name":"tmdrSaid","executionContextName":"tmdr"})");
    cdp(v, L"Emulation.setScrollbarsHidden", R"({"hidden":true})");
    return cdp_now(v, L"Page.addScriptToEvaluateOnNewDocument", "{\"worldName\":\"tmdr\",\"source\":" + quoted(page_script(script)) + "}", nullptr);
}

uint32_t web_open(uint32_t role, const WebGeometry *g, const uint8_t *scheme, size_t scheme_len, const uint8_t *user_script, size_t user_script_len) {
    // WebView2 learns the schemes when it starts, so only those two can be asked for.
    std::wstring name = win_wide((const char *)scheme, scheme_len);
    bool known = name.empty();
    for (auto *s : SCHEMES) known = known || name == s;
    if (!known || (!environment && !make_environment())) return 0;

    auto made = std::make_unique<View>();
    View *v = made.get();
    v->vid = next_view++;
    v->role = role;
    v->scale = view_scale;
    v->window = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"tmdr", L"", WS_POPUP, 0, 0, 1, 1, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    v->controller = v->window ? make_controller(v->window) : Com<ICoreWebView2Controller>();
    if (!v->controller || FAILED(v->controller->get_CoreWebView2(v->web.out()))) {
        if (v->window) DestroyWindow(v->window);
        return 0;
    }
    uint32_t vid = v->vid;
    views[vid] = std::move(made);
    if (auto c = v->controller.as<ICoreWebView2Controller3>()) {
        c->put_ShouldDetectMonitorScaleChanges(FALSE);
        c->put_BoundsMode(COREWEBVIEW2_BOUNDS_MODE_USE_RAW_PIXELS);
        c->put_RasterizationScale(v->scale);
    }
    WebGeometry size = {g->css_w ? g->css_w : 100, g->css_h ? g->css_h : 100};
    web_resize(vid, &size);
    v->controller->put_IsVisible(TRUE);
    set_up(v);
    // A field shows its focus only in the active window.
    cdp(v, L"Emulation.setFocusEmulationEnabled", R"({"enabled":true})");
    bool ok = true;
    if (role == WEB_ROLE_PAGE) ok = set_up_page(v, str_of(user_script, user_script_len));
    else {
        struct Done {
            bool done = false;
        };
        auto d = std::make_shared<Done>();
        v->web->AddScriptToExecuteOnDocumentCreated(ENGINE_PRELUDE, on<ICoreWebView2AddScriptToExecuteOnDocumentCreatedCompletedHandler>([d](HRESULT, LPCWSTR) { d->done = true; }).get());
        ok = win_run_until(d->done, 10000);
    }
    if (ok) return vid;
    web_close(vid);
    return 0;
}

void web_close(uint32_t vid) {
    auto at = views.find(vid);
    if (at == views.end()) return;
    std::unique_ptr<View> v = std::move(at->second);
    views.erase(at);
    // A page that waits for an answer keeps the browser from closing it.
    for (auto c = calls.begin(); c != calls.end();) {
        if (c->second.vid != vid) {
            ++c;
            continue;
        }
        if (c->second.deferral) c->second.deferral->Complete();
        c = calls.erase(c);
    }
    for (auto t = tasks.begin(); t != tasks.end();) {
        if (t->second.vid != vid) {
            ++t;
            continue;
        }
        t->second.deferral->Complete();
        t = tasks.erase(t);
    }
    v->controller->Close();
    DestroyWindow(v->window);
}

void web_resize(uint32_t vid, const WebGeometry *g) {
    View *v = view_of(vid);
    if (!v) return;
    v->size = *g;
    int w = (int)std::lround(g->css_w * v->scale), h = (int)std::lround(g->css_h * v->scale);
    act(v, [vid, w, h] {
        if (View *view = view_of(vid)) {
            SetWindowPos(view->window, nullptr, 0, 0, w, h, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
            view->controller->put_Bounds(RECT{0, 0, w, h});
        }
    });
}

void web_set_dark(uint32_t vid, uint32_t dark) {
    View *v = view_of(vid);
    if (v) cdp(v, L"Emulation.setEmulatedMedia", std::string(R"({"features":[{"name":"prefers-color-scheme","value":")") + (dark ? "dark" : "light") + "\"}]}");
}

void web_load_url(uint32_t vid, const uint8_t *url, size_t len) {
    std::wstring u = win_wide((const char *)url, len);
    if (View *v = view_of(vid)) {
        act(v, [vid, u] {
            View *view = view_of(vid);
            if (!view) return;
            view->expect++;
            if (FAILED(view->web->Navigate(u.c_str()))) view->expect--;
        });
    }
}

// NavigateToString takes no base URL and 2 MB at most. So the view goes to the base URL, and on_request answers with
// the text there.
void web_load_html(uint32_t vid, const uint8_t *html, size_t len, const uint8_t *base, size_t base_len) {
    View *v = view_of(vid);
    if (!v) return;
    v->html = str_of(html, len);
    v->base = base_len ? str_of(base, base_len) : "tmdr://html/";
    v->web->AddWebResourceRequestedFilter(wide(v->base).c_str(), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
    std::string at = v->base;
    web_load_url(vid, (const uint8_t *)at.data(), at.size());
}

void web_reload(uint32_t vid) {
    if (View *v = view_of(vid)) {
        act(v, [vid] {
            View *view = view_of(vid);
            if (!view) return;
            view->expect++;
            if (FAILED(view->web->Reload())) view->expect--;
        });
    }
}

struct History {
    int32_t active = 0;
    std::vector<std::pair<int64_t, std::string>> entries;  // the browser's id, and the URL
};

// WebView2 starts a view with an about:blank that nobody asked for.
static bool history_of(View *v, History *out) {
    Json j;
    if (!cdp_now(v, L"Page.getNavigationHistory", "{}", &j)) return false;
    out->active = (int32_t)j["currentIndex"].number;
    for (auto &e : j["entries"].kids) out->entries.emplace_back((int64_t)e.second["id"].number, e.second["url"].text);
    if (out->entries.size() > 1 && out->entries[0].second == "about:blank") {
        out->entries.erase(out->entries.begin());
        if (out->active) out->active--;
    }
    return true;
}

int32_t web_go_to(uint32_t vid, uint32_t index) {
    View *v = view_of(vid);
    History h;
    if (!v || !history_of(v, &h) || index >= h.entries.size()) return -1;
    if ((int32_t)index == h.active) return 0;
    v->pending = (int32_t)index;
    v->expect++;
    cdp(v, L"Page.navigateToHistoryEntry", "{\"entryId\":" + std::to_string(h.entries[index].first) + "}");
    return 0;
}

int64_t web_history(uint32_t vid, uint8_t *out, size_t cap) {
    View *v = view_of(vid);
    History h;
    if (!v || !history_of(v, &h)) return -1;
    int32_t active = v->pending >= 0 && (size_t)v->pending < h.entries.size() ? v->pending : h.active;
    std::string json = "{\"active\":" + std::to_string(active) + ",\"urls\":[";
    for (size_t i = 0; i < h.entries.size(); i++) json += (i ? "," : "") + quoted(h.entries[i].second);
    json += "]}";
    if (json.size() > cap) return -(int64_t)json.size();
    memcpy(out, json.data(), json.size());
    return (int64_t)json.size();
}

// ------------------------------------------------------------------ scripts

// What Runtime.evaluate answered: its value as the runtime wants it, or why it failed.
static bool evaluated(bool ok, const wchar_t *answer, bool raw, std::string *out) {
    Json j = json_of(answer);
    const Json &wrong = j["exceptionDetails"];
    if (!ok || wrong.kind == Json::Map) {
        const std::string &thrown = wrong["exception"]["description"].text;
        *out = !ok ? (j["message"].text.empty() ? "the script did not run" : j["message"].text) : thrown.empty() ? wrong["text"].text : thrown.substr(0, thrown.find("\n    at "));
        return false;
    }
    const Json &value = j["result"]["value"];
    *out = !raw && value.kind == Json::String ? value.text : "null";
    return true;
}

// Runs `args` of Runtime.evaluate in `world` of the document the view shows.
static void evaluate_in(uint32_t vid, uint32_t world, const std::string &args, Answer then) {
    View *v = view_of(vid);
    if (!v) return then(false, nullptr);
    if (!world) return cdp(v, L"Runtime.evaluate", "{" + args + "}", then);
    if (!v->world.empty()) return cdp(v, L"Runtime.evaluate", "{\"uniqueContextId\":" + quoted(v->world) + "," + args + "}", then);
    // The document has none yet, such as the first one.
    cdp(v, L"Page.createIsolatedWorld", "{\"worldName\":\"tmdr\",\"frameId\":" + quoted(v->frame) + "}", [vid, args, then](bool ok, const wchar_t *json) {
        View *view = view_of(vid);
        if (!ok || !view) return then(false, json);
        cdp(view, L"Runtime.evaluate", "{\"contextId\":" + std::to_string((int64_t)json_of(json)["executionContextId"].number) + "," + args + "}", then);
    });
}

static std::string expression(const std::string &script) {
    return "\"awaitPromise\":true,\"returnByValue\":true,\"expression\":" +
           quoted("(async () => { const v = await (0, eval)(" + quoted(script) + "); return JSON.stringify(v) ?? 'null' })()");
}

void web_eval(uint32_t vid, uint32_t world, uint32_t raw, const uint8_t *script, size_t len, uint64_t request) {
    View *v = view_of(vid);
    if (!v) {
        push_str(WEB_EV_EVALUATED, vid, request, 0, 0, "the view is closed");
        return;
    }
    std::string src = str_of(script, len), args = raw ? "\"expression\":" + quoted(src + "\n;void 0") : expression(src);
    act(v, [=] {
        evaluate_in(vid, world, args, [=](bool ok, const wchar_t *json) {
            std::string value;
            bool fine = evaluated(ok, json, raw != 0, &value);
            push_str(WEB_EV_EVALUATED, vid, request, fine, 0, value);
        });
    });
}

// ------------------------------------------------------------------ input

static void input(uint32_t vid, const wchar_t *method, const std::string &args) {
    if (View *v = view_of(vid)) {
        act(v, [vid, method, args] {
            if (View *view = view_of(vid)) cdp(view, method, args);
        });
    }
}

void web_insert_text(uint32_t vid, const uint8_t *text, size_t text_len) { input(vid, L"Input.insertText", "{\"text\":" + quoted(str_of(text, text_len)) + "}"); }

static std::string modifiers_of(uint32_t mods) {
    return std::to_string((mods & 1 ? 8 : 0) | (mods & 2 ? 1 : 0) | (mods & 4 ? 2 : 0) | (mods & 8 ? 4 : 0));
}

void web_pointer(uint32_t vid, const WebPointer *p) {
    static const char *const buttons[] = {"left", "middle", "right"};
    static const int held[] = {1, 4, 2};
    uint32_t b = p->button < 3 ? p->button : 0;
    bool down = p->kind == WEB_POINTER_DOWN, up = p->kind == WEB_POINTER_UP, drag = p->kind == WEB_POINTER_DRAG, leave = p->kind == WEB_POINTER_LEAVE;
    char args[256];
    snprintf(args, sizeof args, R"({"type":"%s","x":%.3f,"y":%.3f,"button":"%s","buttons":%d,"clickCount":%u,"modifiers":%s})",
             down ? "mousePressed" : up ? "mouseReleased" : "mouseMoved", leave ? -1.0 : p->x, leave ? -1.0 : p->y, down || up || drag ? buttons[b] : "none",
             down || drag ? held[b] : 0, down || up ? p->clicks : 0, modifiers_of(p->mods).c_str());
    input(vid, L"Input.dispatchMouseEvent", args);
}

struct Key {
    int code;  // Windows' virtual key
    std::string name;
};

// tmdr's neutral key codes (keys.blood).
static Key key_of(uint32_t code, const std::string &text) {
    static const Key moves[] = {{VK_INSERT, "Insert"}, {VK_DELETE, "Delete"},   {VK_LEFT, "ArrowLeft"},  {VK_RIGHT, "ArrowRight"}, {VK_UP, "ArrowUp"},
                                {VK_DOWN, "ArrowDown"}, {VK_PRIOR, "PageUp"}, {VK_NEXT, "PageDown"}, {VK_HOME, "Home"},        {VK_END, "End"}};
    switch (code) {
    case 13: return {VK_RETURN, "Enter"};
    case 9: return {VK_TAB, "Tab"};
    case 127: return {VK_BACK, "Backspace"};
    case 27: return {VK_ESCAPE, "Escape"};
    default: break;
    }
    if (code >= 57348 && code < 57348 + ARRAYSIZE(moves)) return moves[code - 57348];
    if (code >= 57364 && code < 57364 + 12) return {(int)(VK_F1 + code - 57364), "F" + std::to_string(code - 57363)};
    wchar_t units[2] = {(wchar_t)code, 0};
    if (code > 0xFFFF) {
        units[0] = (wchar_t)(0xD7C0 + (code >> 10));
        units[1] = (wchar_t)(0xDC00 + (code & 0x3FF));
    }
    SHORT vk = code <= 0xFFFF ? VkKeyScanW(units[0]) : (SHORT)-1;
    return {vk == -1 ? 0 : vk & 0xFF, !text.empty() ? text : win_utf8(units, units[1] ? 2 : 1)};
}

void web_key(uint32_t vid, const WebKey *k, const uint8_t *text, size_t text_len) {
    bool up = k->kind == WEB_KEY_UP;
    // Ctrl and Super with a key write nothing.
    std::string typed = up || (k->mods & 12) ? "" : k->code == 13 ? "\r" : k->code >= 32 && k->code != 127 && k->code < 57344 ? str_of(text, text_len) : "";
    Key key = key_of(k->code, k->code >= 32 && k->code != 127 && k->code < 57344 ? str_of(text, text_len) : "");
    std::string args = std::string("{\"type\":\"") + (up ? "keyUp" : typed.empty() ? "rawKeyDown" : "keyDown") + "\",\"modifiers\":" + modifiers_of(k->mods) +
                       ",\"key\":" + quoted(key.name) + ",\"windowsVirtualKeyCode\":" + std::to_string(key.code) + ",\"autoRepeat\":" + (k->repeat ? "true" : "false");
    if (!typed.empty()) args += ",\"text\":" + quoted(typed);
    input(vid, L"Input.dispatchKeyEvent", args + "}");
}

// ------------------------------------------------------------------ frames

struct Pixels {
    uint32_t w = 0, h = 0;
    std::vector<uint8_t> rgba;
};

// The bytes of the "data" of a Page.captureScreenshot answer.
static std::vector<uint8_t> image_of(const wchar_t *json) {
    static const auto digits = [] {
        std::vector<int8_t> d(128, -1);
        const char *all = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for (int i = 0; all[i]; i++) d[(size_t)all[i]] = (int8_t)i;
        return d;
    }();
    std::vector<uint8_t> out;
    const wchar_t *p = json ? wcsstr(json, L"\"data\":\"") : nullptr;
    if (!p) return out;
    out.reserve(wcslen(p) * 3 / 4);
    uint32_t bits = 0;
    int have = 0;
    for (p += 8; *p < 128 && digits[(size_t)*p] >= 0; p++) {
        bits = bits << 6 | (uint32_t)digits[(size_t)*p];
        if ((have += 6) >= 8) out.push_back((uint8_t)(bits >> (have -= 8)));
    }
    return out;
}

static bool decode(const std::vector<uint8_t> &image, Pixels *out) {
    Com<IWICImagingFactory> factory;
    Com<IWICStream> stream;
    Com<IWICBitmapDecoder> decoder;
    Com<IWICBitmapFrameDecode> frame;
    Com<IWICBitmapSource> rgba;
    if (image.empty() || FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, __uuidof(IWICImagingFactory), (void **)factory.out())) ||
        FAILED(factory->CreateStream(stream.out())) || FAILED(stream->InitializeFromMemory((BYTE *)image.data(), (DWORD)image.size())) ||
        FAILED(factory->CreateDecoderFromStream(stream.get(), nullptr, WICDecodeMetadataCacheOnDemand, decoder.out())) || FAILED(decoder->GetFrame(0, frame.out())) ||
        FAILED(WICConvertBitmapSource(GUID_WICPixelFormat32bppRGBA, frame.get(), rgba.out())) || FAILED(rgba->GetSize(&out->w, &out->h)))
        return false;
    out->rgba.resize((size_t)out->w * out->h * 4);
    return SUCCEEDED(rgba->CopyPixels(nullptr, out->w * 4, (UINT)out->rgba.size(), out->rgba.data()));
}

// Rows [y, y + h) of the image as rows `w` pixels wide. With a scale that is no whole number the image can be a pixel
// or two short of the pane: those repeat its last column.
static bool rows_of(const Pixels &from, size_t y, size_t w, size_t h, uint8_t *rgba) {
    if (!w || !from.w || y + h > from.h) return false;
    size_t copy = w < from.w ? w : from.w;
    for (size_t r = 0; r < h; r++) {
        const uint8_t *in = from.rgba.data() + (y + r) * from.w * 4;
        uint8_t *out = rgba + r * w * 4;
        memcpy(out, in, copy * 4);
        for (size_t c = copy; c < w; c++) memcpy(out + c * 4, out + (copy - 1) * 4, 4);
    }
    return true;
}

// Takes a PNG of `rect` of what the view shows; empty when that fails. Scripts sent before it have run.
static void capture(uint32_t vid, const WebRect &rect, std::function<void(std::vector<uint8_t>)> then) {
    View *v = view_of(vid);
    if (!v) return then({});
    auto shot = [then](bool ok, const wchar_t *json) { then(ok ? image_of(json) : std::vector<uint8_t>()); };
    if (!rect.w) return cdp(v, L"Page.captureScreenshot", R"({"format":"png","optimizeForSpeed":true})", shot);
    uint32_t top = rect.y > 0 ? (uint32_t)rect.y : 0, h = rect.h;
    if (top + h > v->size.css_h) h = top < v->size.css_h ? v->size.css_h - top : 0;
    // The protocol wants the rectangle's place in the document.
    cdp(v, L"Runtime.evaluate", R"({"returnByValue":true,"expression":"[visualViewport.pageLeft, visualViewport.pageTop]"})", [=](bool ok, const wchar_t *json) {
        View *view = view_of(vid);
        Json j = json_of(json);
        const Json &at = j["result"]["value"];
        if (!ok || !view || at.kids.size() != 2) return then({});
        char args[256];
        snprintf(args, sizeof args, R"({"format":"png","optimizeForSpeed":true,"clip":{"x":%.3f,"y":%.3f,"width":%u,"height":%u,"scale":1}})",
                 at.kids[0].second.number + rect.x, at.kids[1].second.number + rect.y, rect.w, h);
        cdp(view, L"Page.captureScreenshot", args, shot);
    });
}

int32_t web_snapshot(uint32_t vid, const WebRect *rect, uint8_t *rgba, size_t cap, WebFrameInfo *out) {
    View *v = view_of(vid);
    if (!v) return -1;
    double t0 = web_now_ms();
    if (!win_run_until(v->idle, 5000)) return -2;
    struct Shot {
        bool done = false;
        std::vector<uint8_t> image;
    };
    auto s = std::make_shared<Shot>();
    capture(vid, *rect, [s](std::vector<uint8_t> image) {
        s->image = std::move(image);
        s->done = true;
    });
    if (!win_run_until(s->done, 5000)) return -2;
    Pixels p;
    if (!decode(s->image, &p)) return -3;
    size_t w = out->px_w ? out->px_w : p.w, h = p.h;
    out->width = (uint32_t)w;
    out->height = (uint32_t)h;
    out->backing = v->scale;
    int32_t rc = w * h * 4 > cap ? -5 : rows_of(p, 0, w, h, rgba) ? 0 : -4;
    out->ms = web_now_ms() - t0;
    return rc;
}

// ---- snapshots taken elsewhere in the page (web_peek)

struct Peek {
    uint64_t request;
    uint32_t vid, w, skip, rows, x0, x1;
    double started, ms = 0;
    std::string before, after, error, shm;
    bool shm_made = false;
    std::vector<uint8_t> image, rgba;       // the rows that count
    std::vector<uint64_t> hashes, masked;
};

static std::map<uint64_t, std::shared_ptr<Peek>> peeks;

// One thread that makes pixels of what peeks took.
static std::thread peek_thread;
static std::mutex peek_lock;
static std::condition_variable peek_more;
static std::deque<std::shared_ptr<Peek>> peek_queue;
static bool peek_stopped;

static void peek_say(const std::shared_ptr<Peek> &k) {
    k->ms = web_now_ms() - k->started;
    if (!k->error.empty()) return push_str(WEB_EV_PEEKED, k->vid, k->request, 0, 0, k->error);
    peeks[k->request] = k;
    push_str(WEB_EV_PEEKED, k->vid, k->request, 1, k->shm_made, "[" + k->before + "," + k->after + "]");
}

static void peek_pixels(Peek *k) {
    Pixels p;
    k->rgba.resize((size_t)k->w * k->rows * 4);
    if (!decode(k->image, &p) || !k->rows || !rows_of(p, k->skip, k->w, k->rows, k->rgba.data())) {
        k->error = "too few rows";
        return;
    }
    k->hashes.resize(k->rows);
    k->masked.resize(k->rows);
    plat_row_hashes_split(k->rgba.data(), k->rgba.size(), k->w, 0, k->x0, k->x1, k->hashes.data(), k->rows, k->masked.data(), k->rows);
    if (!k->shm.empty()) k->shm_made = plat_shm_put((const uint8_t *)k->shm.data(), k->shm.size(), k->rgba.data(), k->rgba.size()) == 0;
}

static void peek_work() {
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    std::unique_lock<std::mutex> hold(peek_lock);
    for (;;) {
        peek_more.wait(hold, [] { return peek_stopped || !peek_queue.empty(); });
        if (peek_stopped) break;
        auto k = std::move(peek_queue.front());
        peek_queue.pop_front();
        hold.unlock();
        peek_pixels(k.get());
        win_post([k] { peek_say(k); });
        hold.lock();
    }
    hold.unlock();
    CoUninitialize();
}

static void peek_taken(const std::shared_ptr<Peek> &k) {
    if (View *v = view_of(k->vid)) let_go(v);
    if (!k->error.empty()) return peek_say(k);
    std::lock_guard<std::mutex> hold(peek_lock);
    if (peek_stopped) return;
    if (!peek_thread.joinable()) peek_thread = std::thread(peek_work);
    peek_queue.push_back(k);
    peek_more.notify_one();
}

// The browser takes a snapshot when the page next has a frame, so a script sent right behind it would run first. Each
// step waits for the one before, and what the runtime does to the page meanwhile waits for all three.
static void peek_run(const std::shared_ptr<Peek> &k, const std::string &before, const std::string &after, const WebRect &rect) {
    View *view = view_of(k->vid);
    if (!view) return;
    view->idle = false;
    auto script = [](const std::string &s) { return "\"returnByValue\":true,\"expression\":" + quoted("JSON.stringify(" + s + ") ?? 'null'"); };
    std::string then = script(after);
    evaluate_in(k->vid, 1, script(before), [=](bool ok, const wchar_t *json) {
        if (!evaluated(ok, json, false, &k->before)) k->error = k->before;
        auto last = [=] {
            evaluate_in(k->vid, 1, then, [=](bool fine, const wchar_t *answer) {
                if (!evaluated(fine, answer, false, &k->after) && k->error.empty()) k->error = k->after;
                peek_taken(k);
            });
        };
        if (!k->error.empty()) return last();
        capture(k->vid, rect, [=](std::vector<uint8_t> image) {
            k->image = std::move(image);
            if (k->image.empty()) k->error = "no snapshot";
            last();
        });
    });
}

void web_peek(uint32_t vid, const WebRect *rect, uint32_t px_w, uint32_t skip, uint32_t rows, uint32_t x0, uint32_t x1, const uint8_t *before,
              size_t before_len, const uint8_t *after, size_t after_len, const uint8_t *shm, size_t shm_len, uint64_t request) {
    View *v = view_of(vid);
    if (!v) {
        push_str(WEB_EV_PEEKED, vid, request, 0, 0, "the view is closed");
        return;
    }
    auto k = std::make_shared<Peek>();
    k->request = request;
    k->vid = vid;
    k->w = px_w;
    k->skip = skip;
    k->rows = rows;
    k->x0 = x0;
    k->x1 = x1;
    k->started = web_now_ms();
    k->shm = str_of(shm, shm_len);
    std::string first = str_of(before, before_len), last = str_of(after, after_len);
    WebRect r = *rect;
    act(v, [=] { peek_run(k, first, last, r); });
}

int32_t web_peek_take(uint64_t request, uint64_t *hashes, size_t rows, uint64_t *masked, size_t masked_rows, uint8_t *rgba, size_t cap, WebFrameInfo *out) {
    std::shared_ptr<Peek> k;
    if (!take(peeks, request, &k)) return -1;
    out->width = k->w;
    out->height = k->rows;
    out->ms = k->ms;
    if (rows < k->rows || masked_rows < k->rows || (cap && cap < k->rgba.size())) return -5;
    memcpy(hashes, k->hashes.data(), k->rows * sizeof(uint64_t));
    memcpy(masked, k->masked.data(), k->rows * sizeof(uint64_t));
    if (cap) memcpy(rgba, k->rgba.data(), k->rgba.size());
    return 0;
}

void web_peek_stop(void) {
    {
        std::lock_guard<std::mutex> hold(peek_lock);
        peek_stopped = true;
        peek_more.notify_one();
    }
    if (peek_thread.joinable()) peek_thread.join();
}
