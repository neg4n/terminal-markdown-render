// The one loop of web.h on Windows: window messages (WebView2's callbacks come as those), the console, sockets,
// directory watches and signals.
#include "win.h"

#include <mutex>
#include <vector>

double web_now_ms(void) {
    static LARGE_INTEGER frequency;
    if (!frequency.QuadPart) QueryPerformanceFrequency(&frequency);
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    return (double)now.QuadPart * 1000.0 / (double)frequency.QuadPart;
}

// Every push happens on the main thread, inside a wait that looks at the queue next.
void web_wake(void) {}

// ---- tasks from other threads

static DWORD main_thread;
static std::mutex tasks_lock;
static std::vector<std::function<void()>> tasks;

void win_post(std::function<void()> task) {
    {
        std::lock_guard<std::mutex> hold(tasks_lock);
        tasks.push_back(std::move(task));
    }
    PostThreadMessageW(main_thread, WM_NULL, 0, 0);
}

static void run_tasks() {
    std::vector<std::function<void()>> now;
    {
        std::lock_guard<std::mutex> hold(tasks_lock);
        now.swap(tasks);
    }
    for (auto &task : now) task();
}

static void pump() {
    MSG m;
    while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) {
        TranslateMessage(&m);
        DispatchMessageW(&m);
    }
    run_tasks();
}

static void enter() {
    if (main_thread) return;
    MSG m;
    PeekMessageW(&m, nullptr, 0, 0, PM_NOREMOVE);  // makes the thread's message queue, for win_post
    main_thread = GetCurrentThreadId();
}

bool win_run_until(const bool &done, uint32_t timeout_ms) {
    enter();
    double end = web_now_ms() + timeout_ms;
    for (;;) {
        pump();
        if (done) return true;
        double left = end - web_now_ms();
        if (left <= 0) return false;
        MsgWaitForMultipleObjectsEx(0, nullptr, (DWORD)left + 1, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
    }
}

// ---- fds

struct FdWatch {
    int32_t fd;
    uint32_t token;
    bool said;  // it said the fd is ready, and says it again after the next web_wait begins
};

static std::vector<FdWatch> watched;

int32_t web_watch_fd(int32_t fd, uint32_t token) {
    for (auto &w : watched) {
        if (w.fd == fd) return -1;
    }
    int32_t rc = win_watch(fd, true);
    if (rc == 0) watched.push_back({fd, token, false});
    return rc;
}

void web_unwatch_fd(int32_t fd) {
    for (size_t i = 0; i < watched.size(); i++) {
        if (watched[i].fd != fd) continue;
        win_watch(fd, false);
        watched.erase(watched.begin() + (ptrdiff_t)i);
        return;
    }
}

static void look_at_fds() {
    win_poll_sources();
    for (auto &w : watched) {
        if (w.said || !win_readable(w.fd)) continue;
        w.said = true;
        web_push_event(WEB_EV_FD_READY, 0, w.token, 0, 0, nullptr, 0);
    }
}

uint32_t web_wait(uint32_t timeout_ms) {
    enter();
    for (auto &w : watched) w.said = false;
    double end = web_now_ms() + timeout_ms;
    for (;;) {
        pump();
        look_at_fds();
        double left = end - web_now_ms();
        if (web_events_waiting() || left <= 0) return web_events_waiting();
        HANDLE sources[WIN_SOURCES];
        DWORD n = win_sources(sources);
        // Alertable: a directory watch says what changed in a completion routine of this thread.
        MsgWaitForMultipleObjectsEx(n, sources, (DWORD)left + 1, QS_ALLINPUT, MWMO_INPUTAVAILABLE | MWMO_ALERTABLE);
    }
}
