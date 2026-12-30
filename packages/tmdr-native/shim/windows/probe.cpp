// Throwaway: which way to pixels works on a machine with no desktop user, and how fast. Not part of the shim.
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <DispatcherQueue.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.UI.Composition.h>
#include <winrt/Windows.UI.Composition.Desktop.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <shlwapi.h>
#include <wrl.h>
#include <functional>
#include <string>
#include <cstdio>
#include "WebView2.h"
using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
namespace wc = winrt::Windows::UI::Composition;
namespace wg = winrt::Windows::Graphics;

static double now() { LARGE_INTEGER c, f; QueryPerformanceCounter(&c); QueryPerformanceFrequency(&f); return 1e3 * c.QuadPart / f.QuadPart; }
static bool pump(const bool &done, double ms) {
    double end = now() + ms;
    while (!done) {
        MSG m;
        while (PeekMessageW(&m, 0, 0, 0, PM_REMOVE)) { TranslateMessage(&m); DispatchMessageW(&m); }
        if (done) break;
        double left = end - now();
        if (left <= 0) return false;
        MsgWaitForMultipleObjectsEx(0, 0, (DWORD)left + 1, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    }
    return true;
}
static ComPtr<ICoreWebView2Environment> env;
static HRESULT cdp(ICoreWebView2 *w, const wchar_t *method, const std::wstring &args, std::wstring &out, double ms = 8000) {
    auto done = std::make_shared<bool>(false); auto hr = std::make_shared<HRESULT>(E_PENDING); auto res = std::make_shared<std::wstring>();
    w->CallDevToolsProtocolMethod(method, args.c_str(), Callback<ICoreWebView2CallDevToolsProtocolMethodCompletedHandler>([=](HRESULT h, LPCWSTR j) { *hr = h; if (j) *res = j; *done = true; return S_OK; }).Get());
    if (!pump(*done, ms)) return E_PENDING;
    out = *res; return *hr;
}
static const wchar_t *HTML = L"<!doctype html><style>body{margin:0;font:16px sans-serif}p{margin:8px}</style><body><script>for(let i=0;i<200;i++){const p=document.createElement('p');p.textContent='Row '+i+' The quick brown fox jumps over the lazy dog, again and again and again.';p.style.color=`hsl(${i*7} 80% 40%)`;document.body.append(p)}</script>";

static void measure(ICoreWebView2 *w, const char *name) {
    bool loaded = false; EventRegistrationToken t;
    w->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>([&](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *) { loaded = true; return S_OK; }).Get(), &t);
    w->NavigateToString(HTML);
    printf("[%s] loaded=%d\n", name, pump(loaded, 15000));
    w->remove_NavigationCompleted(t);
    std::wstring out;
    cdp(w, L"Runtime.evaluate", L"{\"expression\":\"new Promise(r=>{let n=0;const t0=performance.now();const f=()=>{n++;performance.now()-t0<500?requestAnimationFrame(f):r(document.visibilityState+' focus='+document.hasFocus()+' raf500='+n+' dpr='+devicePixelRatio+' '+innerWidth+'x'+innerHeight+' gpu='+!!navigator.gpu)};requestAnimationFrame(f);setTimeout(()=>r(document.visibilityState+' raf stalled n='+n),2000)})\",\"awaitPromise\":true}", out);
    printf("[%s] page: %ls\n", name, out.substr(0, 200).c_str());
    for (auto fmt : {COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG}) {
        printf("[%s] CapturePreview %s:", name, fmt == COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG ? "png" : "jpeg");
        for (int i = 0; i < 6; i++) {
            ComPtr<IStream> s; CreateStreamOnHGlobal(0, TRUE, &s);
            auto done = std::make_shared<bool>(false); double t0 = now();
            HRESULT hr = w->CapturePreview(fmt, s.Get(), Callback<ICoreWebView2CapturePreviewCompletedHandler>([=](HRESULT) { *done = true; return S_OK; }).Get());
            bool ok = SUCCEEDED(hr) && pump(*done, 3000);
            STATSTG st{}; s->Stat(&st, STATFLAG_NONAME);
            printf(" %.0fms(%lluK)%s", now() - t0, st.cbSize.QuadPart / 1024, ok ? "" : "TIMEOUT");
            if (!ok) break;
        }
        printf("\n");
    }
    struct { const char *n; const wchar_t *a; } kinds[] = {
        {"png fast", L"{\"format\":\"png\",\"optimizeForSpeed\":true}"},
        {"png", L"{\"format\":\"png\"}"},
        {"webp100 fast", L"{\"format\":\"webp\",\"quality\":100,\"optimizeForSpeed\":true}"},
        {"jpeg90", L"{\"format\":\"jpeg\",\"quality\":90}"},
        {"png fast strip", L"{\"format\":\"png\",\"optimizeForSpeed\":true,\"clip\":{\"x\":0,\"y\":100,\"width\":900,\"height\":40,\"scale\":1}}"},
    };
    for (auto &k : kinds) {
        printf("[%s] cdp %s:", name, k.n);
        for (int i = 0; i < 8; i++) { double t0 = now(); HRESULT hr = cdp(w, L"Page.captureScreenshot", k.a, out, 3000); printf(" %.0fms(%zuK)%s", now() - t0, out.size() / 1024, FAILED(hr) ? "FAIL" : ""); if (FAILED(hr)) break; }
        printf("\n");
    }
    // Is a screenshot in step with the script before it?
    int stale = 0;
    size_t sizes[2] = {0, 0};
    for (int i = 0; i < 20; i++) {
        std::wstring e = L"{\"expression\":\"document.body.style.visibility='" + std::wstring(i % 2 ? L"visible" : L"hidden") + L"'\"}", ignored;
        w->CallDevToolsProtocolMethod(L"Runtime.evaluate", e.c_str(), nullptr);
        cdp(w, L"Page.captureScreenshot", L"{\"format\":\"png\",\"optimizeForSpeed\":true}", out, 3000);
        if (sizes[i % 2] && (out.size() > sizes[i % 2] * 11 / 10 || out.size() < sizes[i % 2] * 9 / 10)) stale++;
        else sizes[i % 2] = out.size();
    }
    printf("[%s] script then screenshot: hidden %zu visible %zu stale %d/20\n", name, sizes[0], sizes[1], stale);
    double t0 = now(); for (int i = 0; i < 50; i++) cdp(w, L"Runtime.evaluate", L"{\"expression\":\"1+1\"}", out); printf("[%s] eval round trip %.2f ms\n", name, (now() - t0) / 50);
    fflush(stdout);
}

int main() {
    setvbuf(stdout, 0, _IOFBF, 1 << 16);
    DWORD sid = 0; ProcessIdToSessionId(GetCurrentProcessId(), &sid);
    USEROBJECTFLAGS f{}; DWORD n; GetUserObjectInformationW(GetProcessWindowStation(), UOI_FLAGS, &f, sizeof f, &n);
    wchar_t ws[64] = L""; GetUserObjectInformationW(GetProcessWindowStation(), UOI_NAME, ws, sizeof ws, &n);
    printf("session %lu active-console %lu winsta %ls visible=%d screen %dx%d\n", sid, WTSGetActiveConsoleSessionId(), ws, !!(f.dwFlags & WSF_VISIBLE), GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    winrt::init_apartment(winrt::apartment_type::single_threaded);
    LPWSTR ver = 0; HRESULT hr = GetAvailableCoreWebView2BrowserVersionString(nullptr, &ver);
    printf("runtime %ls hr=%08lx\n", ver ? ver : L"(none)", hr);
    WNDCLASSW c{}; c.lpfnWndProc = DefWindowProcW; c.hInstance = GetModuleHandleW(0); c.lpszClassName = L"probe"; RegisterClassW(&c);
    wchar_t dir[MAX_PATH]; GetTempPathW(MAX_PATH, dir); wcscat_s(dir, L"tmdr-probe");
    bool done = false; double t0 = now();
    hr = CreateCoreWebView2EnvironmentWithOptions(nullptr, dir, nullptr, Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([&](HRESULT h, ICoreWebView2Environment *e) { hr = h; env = e; done = true; return S_OK; }).Get());
    pump(done, 30000);
    printf("environment hr=%08lx in %.0f ms\n", hr, now() - t0); fflush(stdout);
    if (!env) return 1;
    struct { const char *name; bool message, shown, webVisible; int w, h; } cases[] = {
        {"off-screen shown window", false, true, true, 1800, 1200},
        {"never shown window", false, false, true, 1800, 1200},
        {"HWND_MESSAGE", true, false, true, 1800, 1200},
        {"off-screen, IsVisible false", false, true, false, 1800, 1200},
        {"never shown, 2898x1480", false, false, true, 2898, 1480},
    };
    for (auto &k : cases) {
        HWND h = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"probe", L"", WS_POPUP, -32000, -32000, k.w, k.h, 0, 0, c.hInstance, 0);
        if (k.shown) ShowWindow(h, SW_SHOWNOACTIVATE);
        ComPtr<ICoreWebView2Controller> ctl; done = false; t0 = now();
        env->CreateCoreWebView2Controller(k.message ? HWND_MESSAGE : h, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>([&](HRESULT x, ICoreWebView2Controller *v) { hr = x; ctl = v; done = true; return S_OK; }).Get());
        bool ok = pump(done, 20000);
        printf("\n[%s] controller %d hr=%08lx %.0f ms\n", k.name, ok, hr, now() - t0);
        if (!ctl) continue;
        RECT r{0, 0, k.w, k.h}; ctl->put_Bounds(r); ctl->put_IsVisible(k.webVisible);
        ComPtr<ICoreWebView2> w; ctl->get_CoreWebView2(&w);
        measure(w.Get(), k.name);
        ctl->Close(); DestroyWindow(h);
    }
    // Composition: the page as a visual, captured with Windows.Graphics.Capture.
    try {
        DispatcherQueueOptions o{sizeof o, DQTYPE_THREAD_CURRENT, DQTAT_COM_NONE};
        winrt::Windows::System::DispatcherQueueController dq{nullptr};
        winrt::check_hresult(CreateDispatcherQueueController(o, reinterpret_cast<ABI::Windows::System::IDispatcherQueueController **>(winrt::put_abi(dq))));
        printf("\n[visual] capture supported=%d\n", wg::Capture::GraphicsCaptureSession::IsSupported());
        wc::Compositor comp; auto root = comp.CreateContainerVisual(); int W = 1800, H = 1200; root.Size({(float)W, (float)H}); root.IsVisible(true);
        auto target = comp.CreateContainerVisual(); target.Size({(float)W, (float)H}); root.Children().InsertAtTop(target);
        HWND h = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"probe", L"", WS_POPUP, -32000, -32000, W, H, 0, 0, c.hInstance, 0);
        ComPtr<ICoreWebView2Environment3> e3; env.As(&e3); ComPtr<ICoreWebView2CompositionController> cc; done = false;
        e3->CreateCoreWebView2CompositionController(h, Callback<ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler>([&](HRESULT x, ICoreWebView2CompositionController *v) { hr = x; cc = v; done = true; return S_OK; }).Get());
        pump(done, 20000); printf("[visual] controller hr=%08lx\n", hr);
        winrt::check_hresult(hr);
        winrt::check_hresult(cc->put_RootVisualTarget(target.as<::IUnknown>().get()));
        ComPtr<ICoreWebView2Controller> ctl; cc.As(&ctl); RECT r{0, 0, W, H}; ctl->put_Bounds(r); ctl->put_IsVisible(TRUE);
        ComPtr<ICoreWebView2> w; ctl->get_CoreWebView2(&w);
        measure(w.Get(), "visual");
        ComPtr<ID3D11Device> dev; ComPtr<ID3D11DeviceContext> ctx; const char *driver = "hardware";
        if (FAILED(D3D11CreateDevice(0, D3D_DRIVER_TYPE_HARDWARE, 0, D3D11_CREATE_DEVICE_BGRA_SUPPORT, 0, 0, D3D11_SDK_VERSION, &dev, 0, &ctx))) { driver = "warp"; winrt::check_hresult(D3D11CreateDevice(0, D3D_DRIVER_TYPE_WARP, 0, D3D11_CREATE_DEVICE_BGRA_SUPPORT, 0, 0, D3D11_SDK_VERSION, &dev, 0, &ctx)); }
        ComPtr<IDXGIDevice> dx; dev.As(&dx); winrt::com_ptr<::IInspectable> insp; winrt::check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dx.Get(), insp.put()));
        auto wd = insp.as<wg::DirectX::Direct3D11::IDirect3DDevice>();
        auto item = wg::Capture::GraphicsCaptureItem::CreateFromVisual(root);
        auto pool = wg::Capture::Direct3D11CaptureFramePool::CreateFreeThreaded(wd, wg::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, {W, H});
        auto session = pool.CreateCaptureSession(item); session.StartCapture();
        D3D11_TEXTURE2D_DESC d{(UINT)W, (UINT)H, 1, 1, DXGI_FORMAT_B8G8R8A8_UNORM, {1, 0}, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ, 0}; ComPtr<ID3D11Texture2D> st; dev->CreateTexture2D(&d, 0, &st);
        std::string buf; buf.resize(W * H * 4);
        auto grab = [&](double ms, double &map) -> bool {
            double end = now() + ms;
            while (now() < end) {
                if (auto fr = pool.TryGetNextFrame()) {
                    double t = now(); auto acc = fr.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>(); ComPtr<ID3D11Texture2D> tex; acc->GetInterface(IID_PPV_ARGS(&tex));
                    ctx->CopyResource(st.Get(), tex.Get()); D3D11_MAPPED_SUBRESOURCE m; ctx->Map(st.Get(), 0, D3D11_MAP_READ, 0, &m);
                    for (int y = 0; y < H; y++) memcpy(&buf[y * W * 4], (char *)m.pData + y * m.RowPitch, W * 4); ctx->Unmap(st.Get(), 0); map = now() - t; return true;
                }
                bool no = false; pump(no, 1);
            }
            return false;
        };
        double map = 0; bool any = grab(3000, map); printf("[visual] d3d %s first frame %d copy %.1f ms px %02x%02x%02x\n", driver, any, map, (unsigned char)buf[2], (unsigned char)buf[1], (unsigned char)buf[0]);
        printf("[visual] script to its frame in memory:");
        for (int i = 0; i < 12; i++) {
            std::wstring out; int v = 10 + i * 20; double a = now(); cdp(w.Get(), L"Runtime.evaluate", L"{\"expression\":\"document.documentElement.style.background=document.body.style.background='rgb(" + std::to_wstring(v) + L",0,0)'\"}", out);
            bool got = false; while (now() - a < 2000 && !got) if (grab(500, map)) got = (unsigned char)buf[2] == v;
            printf(" %.0fms%s(copy %.1f)", now() - a, got ? "" : "NEVER", map);
        }
        printf("\n"); session.Close(); pool.Close(); ctl->Close();
    } catch (winrt::hresult_error const &e) { printf("[visual] failed %08lx %ls\n", (long)e.code(), e.message().c_str()); }
    fflush(stdout);
    TerminateProcess(GetCurrentProcess(), 0);
}
