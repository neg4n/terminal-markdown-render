// plat.h on Windows: the console, files, watches, sockets, processes and the desktop.
//
// The runtime keeps POSIX paths. A path with a drive is `/C:/Users/x` there, as in a file URL, and a network share is
// `/UNC/server/share`. Everything here takes that form as well as Windows' own, and answers it, but for plat_temp_put,
// whose path goes to the terminal.
#include "win.h"

#include <afunix.h>
#include <aclapi.h>
#include <sddl.h>
#include <shellapi.h>
#include <shlobj.h>
#include <tlhelp32.h>
#include <winioctl.h>

#include <atomic>
#include <csignal>
#include <cstdio>
#include <memory>
#include <vector>

// ------------------------------------------------------------------ text, paths and errors

std::wstring win_wide(const char *utf8, size_t len) {
    std::wstring out((size_t)(len ? MultiByteToWideChar(CP_UTF8, 0, utf8, (int)len, nullptr, 0) : 0), L'\0');
    if (len) MultiByteToWideChar(CP_UTF8, 0, utf8, (int)len, out.data(), (int)out.size());
    return out;
}

std::string win_utf8(const wchar_t *text, size_t len) {
    std::string out((size_t)(len ? WideCharToMultiByte(CP_UTF8, 0, text, (int)len, nullptr, 0, nullptr, nullptr) : 0), '\0');
    if (len) WideCharToMultiByte(CP_UTF8, 0, text, (int)len, out.data(), (int)out.size(), nullptr, nullptr);
    return out;
}

// macOS's numbers, as plat.h says.
enum {
    E_PERM = 1, E_NOENT = 2, E_IO = 5, E_NXIO = 6, E_BADF = 9, E_ACCES = 13, E_BUSY = 16, E_EXIST = 17, E_NOTDIR = 20, E_ISDIR = 21,
    E_INVAL = 22, E_NOSPC = 28, E_ROFS = 30, E_PIPE = 32, E_RANGE = 34, E_AGAIN = 35, E_ADDRINUSE = 48, E_CONNRESET = 54, E_CONNREFUSED = 61,
    E_LOOP = 62, E_NAMETOOLONG = 63, E_NOTEMPTY = 66,
};

static int32_t failed(DWORD error = GetLastError()) {
    switch (error) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
    case ERROR_INVALID_NAME:
    case ERROR_BAD_PATHNAME:
    case ERROR_BAD_NETPATH:
    case ERROR_BAD_NET_NAME:
    case ERROR_INVALID_DRIVE:
    case ERROR_NOT_READY: return -E_NOENT;
    case ERROR_ACCESS_DENIED:
    case ERROR_PRIVILEGE_NOT_HELD: return -E_ACCES;
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION: return -E_BUSY;
    case ERROR_FILE_EXISTS:
    case ERROR_ALREADY_EXISTS: return -E_EXIST;
    case ERROR_DIRECTORY: return -E_NOTDIR;
    case ERROR_DISK_FULL:
    case ERROR_HANDLE_DISK_FULL: return -E_NOSPC;
    case ERROR_WRITE_PROTECT: return -E_ROFS;
    case ERROR_DIR_NOT_EMPTY: return -E_NOTEMPTY;
    case ERROR_FILENAME_EXCED_RANGE:
    case ERROR_BUFFER_OVERFLOW: return -E_NAMETOOLONG;
    case ERROR_CANT_RESOLVE_FILENAME: return -E_LOOP;
    case ERROR_INVALID_HANDLE: return -E_BADF;
    case ERROR_INVALID_PARAMETER: return -E_INVAL;
    case ERROR_BROKEN_PIPE:
    case ERROR_NO_DATA: return -E_PIPE;
    case WSAEWOULDBLOCK: return -E_AGAIN;
    case WSAEADDRINUSE: return -E_ADDRINUSE;
    case WSAECONNREFUSED: return -E_CONNREFUSED;
    case WSAECONNRESET:
    case WSAECONNABORTED: return -E_CONNRESET;
    default: return -E_IO;
    }
}

static bool is_drive(const wchar_t *p) {
    return ((p[0] >= L'A' && p[0] <= L'Z') || (p[0] >= L'a' && p[0] <= L'z')) && p[1] == L':';
}

// The full Windows path of (path, len); empty when it holds a NUL.
std::wstring win_native(const uint8_t *path, size_t len) {
    if (!len || memchr(path, 0, len)) return {};
    std::wstring p = win_wide((const char *)path, len);
    if (p[0] == L'/' && is_drive(p.c_str() + 1)) p.erase(0, 1);
    else if (p.compare(0, 5, L"/UNC/") == 0) p.replace(0, 5, L"//");
    // A drive alone is its root, not the folder the process last had there.
    if (p.size() == 2 && is_drive(p.c_str())) p += L'/';
    for (auto &c : p) {
        if (c == L'/') c = L'\\';
    }
    if (p.compare(0, 4, L"\\\\?\\") == 0 || p.compare(0, 4, L"\\\\.\\") == 0) return p;
    DWORD need = GetFullPathNameW(p.c_str(), 0, nullptr, nullptr);
    std::wstring full(need, L'\0');
    full.resize(GetFullPathNameW(p.c_str(), need, full.data(), nullptr));
    // Longer paths only work in this form, whatever the system's settings are.
    if (full.size() >= MAX_PATH - 12) full = full.compare(0, 2, L"\\\\") == 0 ? L"\\\\?\\UNC" + full.substr(1) : L"\\\\?\\" + full;
    return full;
}

// The runtime's form of a full Windows path.
static std::string posix(std::wstring p) {
    if (p.compare(0, 8, L"\\\\?\\UNC\\") == 0) p.replace(0, 8, L"\\UNC\\");
    else if (p.compare(0, 4, L"\\\\?\\") == 0) p.erase(0, 4);
    else if (p.compare(0, 2, L"\\\\") == 0) p.replace(0, 2, L"\\UNC\\");
    if (is_drive(p.c_str())) p.insert(0, 1, L'\\');
    for (auto &c : p) {
        if (c == L'\\') c = L'/';
    }
    return win_utf8(p);
}

static int64_t answer(const std::string &text, uint8_t *out, size_t cap) {
    if (text.size() > cap) return -E_RANGE;
    memcpy(out, text.data(), text.size());
    return (int64_t)text.size();
}

struct Handle {
    HANDLE h;
    explicit Handle(HANDLE handle) : h(handle == INVALID_HANDLE_VALUE ? nullptr : handle) {}
    ~Handle() {
        if (h) CloseHandle(h);
    }
    Handle(const Handle &) = delete;
    Handle &operator=(const Handle &) = delete;
    explicit operator bool() const { return h != nullptr; }
};

constexpr DWORD SHARE_ALL = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

// What a call on `path` that found nothing answers: ENOTDIR when a file stands where a folder should.
static int32_t missing(const std::wstring &path, DWORD error) {
    if (error != ERROR_PATH_NOT_FOUND) return failed(error);
    for (size_t at = path.find_last_of(L'\\'); at != std::wstring::npos && at > 2; at = path.find_last_of(L'\\', at - 1)) {
        DWORD a = GetFileAttributesW(path.substr(0, at).c_str());
        if (a != INVALID_FILE_ATTRIBUTES) return a & FILE_ATTRIBUTE_DIRECTORY ? -E_NOENT : -E_NOTDIR;
    }
    return -E_NOENT;
}

// ------------------------------------------------------------------ fds

// The runtime's fds are small numbers; Windows has handles. 0, 1 and 2 are the standard ones.
enum class Kind { Free, Console, File, Socket };

struct Fd {
    Kind kind = Kind::Free;
    HANDLE in = nullptr, out = nullptr;  // a console's two ends, or a file's one twice
    SOCKET socket = INVALID_SOCKET;
};

static std::vector<Fd> fds(3);

static Fd *fd_of(int32_t fd) {
    if (fd < 0 || (size_t)fd >= fds.size()) return nullptr;
    Fd *f = &fds[(size_t)fd];
    if (fd < 3 && f->kind == Kind::Free) {
        static const DWORD std_handle[] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
        HANDLE h = GetStdHandle(std_handle[fd]);
        if (!h || h == INVALID_HANDLE_VALUE) return nullptr;
        DWORD mode;
        f->kind = GetConsoleMode(h, &mode) ? Kind::Console : Kind::File;
        f->in = f->out = h;
    }
    return f->kind == Kind::Free ? nullptr : f;
}

static int32_t fd_new(Fd f) {
    for (size_t i = 3; i < fds.size(); i++) {
        if (fds[i].kind != Kind::Free) continue;
        fds[i] = f;
        return (int32_t)i;
    }
    fds.push_back(f);
    return (int32_t)fds.size() - 1;
}

void plat_close(int32_t fd) {
    Fd *f = fd_of(fd);
    if (!f || fd < 3) return;
    if (f->kind == Kind::Socket) closesocket(f->socket);
    else {
        CloseHandle(f->in);
        if (f->out != f->in) CloseHandle(f->out);
    }
    *f = Fd();
}

// ------------------------------------------------------------------ the console's input

static std::string typed;         // UTF-8 the console gave and the runtime has not read
static wchar_t half;              // the first half of a character outside the BMP
static bool console_gone, resized;
static HANDLE watched_console;    // ends waits
static uint32_t signal_tokens[64];

enum { SIG_HUP = 1, SIG_INT = 2, SIG_TERM = 15, SIG_WINCH = 28 };

static void type(wchar_t c) {
    if (c >= 0xD800 && c < 0xDC00) {
        half = c;
        return;
    }
    wchar_t pair[2] = {half, c};
    bool whole = half && c >= 0xDC00 && c < 0xE000;
    half = 0;
    typed += whole ? win_utf8(pair, 2) : win_utf8(&c, 1);
}

// Takes every record the console has. With virtual terminal input, keys, the mouse and the terminal's answers all come
// as key records that carry the escape codes' characters. Reading bytes instead would wait at records that carry none.
static void take_records(HANDLE in) {
    INPUT_RECORD records[256];
    DWORD n = 0;
    for (;;) {
        if (!GetNumberOfConsoleInputEvents(in, &n)) {
            console_gone = true;
            return;
        }
        if (!n) return;
        if (!ReadConsoleInputW(in, records, 256, &n)) {
            console_gone = true;
            return;
        }
        for (DWORD i = 0; i < n; i++) {
            const INPUT_RECORD &r = records[i];
            if (r.EventType == WINDOW_BUFFER_SIZE_EVENT) resized = true;
            if (r.EventType != KEY_EVENT) continue;
            const KEY_EVENT_RECORD &k = r.Event.KeyEvent;
            // The character of an Alt code comes when Alt goes up.
            if (!k.uChar.UnicodeChar || (!k.bKeyDown && k.wVirtualKeyCode != VK_MENU)) continue;
            for (WORD j = 0; j < (k.wRepeatCount ? k.wRepeatCount : 1); j++) type(k.uChar.UnicodeChar);
        }
    }
}

// ------------------------------------------------------------------ signals

static HANDLE signal_event;
static std::atomic<uint32_t> signals_pending;
static std::atomic<int> quit_signal;
static std::atomic<bool> write_given_up, writing;
static HANDLE writer;  // the main thread

// How long a write still waits for the terminal once something asked the app to end.
constexpr DWORD QUIT_GRACE_MS = 500;

// Windows runs this on a thread of its own. When the window closes, the process ends as soon as it answers, so it waits
// for the runtime to give the terminal back.
static BOOL WINAPI on_control(DWORD kind) {
    int signo = kind == CTRL_C_EVENT || kind == CTRL_BREAK_EVENT ? SIG_INT : kind == CTRL_CLOSE_EVENT ? SIG_HUP : SIG_TERM;
    if (!signal_tokens[signo]) return FALSE;
    quit_signal = signo;
    signals_pending |= 1u << signo;
    SetEvent(signal_event);
    // A console write waits for a terminal that takes nothing, with no way to time it out. This ends it.
    Sleep(QUIT_GRACE_MS);
    if (writing) {
        write_given_up = true;
        CancelSynchronousIo(writer);
    }
    if (kind != CTRL_C_EVENT && kind != CTRL_BREAK_EVENT) Sleep(INFINITE);
    return TRUE;
}

int32_t plat_watch_signal(int32_t signo, uint32_t token) {
    if (signo != SIG_HUP && signo != SIG_INT && signo != SIG_TERM && signo != SIG_WINCH) return -E_INVAL;
    if (!signal_event) {
        signal_event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        if (!DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &writer, 0, FALSE, DUPLICATE_SAME_ACCESS)) return failed();
        if (!SetConsoleCtrlHandler(on_control, TRUE)) return failed();
    }
    signal_tokens[signo] = token;
    return 0;
}

int32_t plat_write_ended_by(void) { return write_given_up ? quit_signal.load() : 0; }

// ------------------------------------------------------------------ what ends a wait

static HANDLE socket_event;

DWORD win_sources(HANDLE *out) {
    DWORD n = 0;
    if (watched_console && !console_gone) out[n++] = watched_console;
    if (signal_event) out[n++] = signal_event;
    if (socket_event) out[n++] = socket_event;
    return n;
}

void win_poll_sources(void) {
    if (watched_console && !console_gone) take_records(watched_console);
    if (resized) {
        resized = false;
        if (signal_tokens[SIG_WINCH]) web_push_event(WEB_EV_SIGNAL, 0, signal_tokens[SIG_WINCH], SIG_WINCH, 0, nullptr, 0);
    }
    uint32_t came = signals_pending.exchange(0);
    for (uint32_t signo = 0; came; signo++, came >>= 1) {
        if (came & 1) web_push_event(WEB_EV_SIGNAL, 0, signal_tokens[signo], signo, 0, nullptr, 0);
    }
    if (socket_event) ResetEvent(socket_event);
}

bool win_readable(int32_t fd) {
    Fd *f = fd_of(fd);
    if (!f) return false;
    if (f->kind == Kind::Console) return !typed.empty() || console_gone;
    if (f->kind != Kind::Socket) return false;
    WSAPOLLFD p = {f->socket, POLLRDNORM, 0};
    return WSAPoll(&p, 1, 0) > 0;
}

int32_t win_watch(int32_t fd, bool on) {
    Fd *f = fd_of(fd);
    if (!f) return -E_BADF;
    if (f->kind == Kind::Console) watched_console = on ? f->in : nullptr;
    else if (f->kind == Kind::Socket) {
        if (!socket_event) socket_event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        if (WSAEventSelect(f->socket, on ? socket_event : nullptr, on ? FD_READ | FD_ACCEPT | FD_CLOSE : 0) != 0) return failed((DWORD)WSAGetLastError());
    } else return -E_INVAL;
    return 0;
}

// ------------------------------------------------------------------ the tty

static HANDLE raw_in, raw_out;
static DWORD saved_in, saved_out;
static UINT saved_in_page, saved_out_page;
static bool saved;

int32_t plat_tty_open(void) {
    // The console the process belongs to, also when its standard handles are pipes.
    HANDLE in = CreateFileW(L"CONIN$", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (in == INVALID_HANDLE_VALUE) return -E_NXIO;
    HANDLE out = CreateFileW(L"CONOUT$", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (out == INVALID_HANDLE_VALUE) {
        CloseHandle(in);
        return -E_NXIO;
    }
    Fd f;
    f.kind = Kind::Console;
    f.in = in;
    f.out = out;
    return fd_new(f);
}

int32_t plat_isatty(int32_t fd) {
    Fd *f = fd_of(fd);
    return f && f->kind == Kind::Console;
}

constexpr DWORD RAW_IN = ENABLE_VIRTUAL_TERMINAL_INPUT | ENABLE_WINDOW_INPUT | ENABLE_EXTENDED_FLAGS;
constexpr DWORD RAW_OUT = ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING | DISABLE_NEWLINE_AUTO_RETURN;

static void give_back() {
    if (!saved) return;
    SetConsoleMode(raw_in, saved_in);
    SetConsoleMode(raw_out, saved_out);
    SetConsoleCP(saved_in_page);
    SetConsoleOutputCP(saved_out_page);
}

int32_t plat_tty_raw(int32_t fd) {
    Fd *f = fd_of(fd);
    if (!f || f->kind != Kind::Console) return -E_BADF;
    raw_in = f->in;
    raw_out = f->out;
    if (!GetConsoleMode(raw_in, &saved_in) || !GetConsoleMode(raw_out, &saved_out)) return failed();
    saved_in_page = GetConsoleCP();
    saved_out_page = GetConsoleOutputCP();
    saved = true;
    if (!SetConsoleMode(raw_in, RAW_IN) || !SetConsoleMode(raw_out, RAW_OUT)) {
        int32_t rc = failed();
        give_back();
        return rc;
    }
    SetConsoleCP(CP_UTF8);
    SetConsoleOutputCP(CP_UTF8);
    return 0;
}

void plat_tty_restore(int32_t fd) {
    (void)fd;
    give_back();
    saved = false;
}

// The console knows no pixels. The runtime asks the terminal with CSI 16 t.
int32_t plat_tty_size(int32_t fd, PlatWinsize *out) {
    Fd *f = fd_of(fd);
    CONSOLE_SCREEN_BUFFER_INFO info;
    if (!f || f->kind != Kind::Console) return -E_BADF;
    if (!GetConsoleScreenBufferInfo(f->out, &info)) return failed();
    out->cols = (uint32_t)(info.srWindow.Right - info.srWindow.Left + 1);
    out->rows = (uint32_t)(info.srWindow.Bottom - info.srWindow.Top + 1);
    out->px_w = out->px_h = 0;
    return 0;
}

// Nothing here can take back what the console passed on.
void plat_tty_drop_output(int32_t fd) { (void)fd; }

int64_t plat_read(int32_t fd, uint8_t *buf, size_t cap) {
    Fd *f = fd_of(fd);
    if (!f) return -E_BADF;
    if (f->kind == Kind::Console) {
        if (!console_gone) take_records(f->in);
        if (typed.empty()) return console_gone ? 0 : -E_AGAIN;
        size_t n = typed.size() < cap ? typed.size() : cap;
        memcpy(buf, typed.data(), n);
        typed.erase(0, n);
        return (int64_t)n;
    }
    if (f->kind == Kind::Socket) {
        int n = recv(f->socket, (char *)buf, (int)(cap < INT_MAX ? cap : INT_MAX), 0);
        return n >= 0 ? n : failed((DWORD)WSAGetLastError());
    }
    DWORD n = 0;
    if (ReadFile(f->in, buf, (DWORD)(cap < MAXDWORD ? cap : MAXDWORD), &n, nullptr)) return n;
    return GetLastError() == ERROR_BROKEN_PIPE ? 0 : failed();
}

int64_t plat_write(int32_t fd, const uint8_t *buf, size_t len) {
    Fd *f = fd_of(fd);
    if (!f) return -E_BADF;
    if (f->kind == Kind::Socket) {
        int n = send(f->socket, (const char *)buf, (int)(len < INT_MAX ? len : INT_MAX), 0);
        return n >= 0 ? n : failed((DWORD)WSAGetLastError());
    }
    if (write_given_up) return -E_AGAIN;
    DWORD n = 0;
    writing = true;
    BOOL ok = WriteFile(f->out, buf, (DWORD)(len < (1u << 16) ? len : 1u << 16), &n, nullptr);
    DWORD error = GetLastError();
    writing = false;
    if (ok) return n;
    return error == ERROR_OPERATION_ABORTED ? -E_AGAIN : failed(error);
}

int32_t plat_write_all(int32_t fd, const uint8_t *buf, size_t len) {
    for (size_t at = 0; at < len;) {
        int64_t n = plat_write(fd, buf + at, len - at);
        Fd *f = fd_of(fd);
        if (n > 0) at += (size_t)n;
        else if (n == -E_AGAIN && f && f->kind == Kind::Socket) {
            WSAPOLLFD p = {f->socket, POLLWRNORM, 0};
            if (WSAPoll(&p, 1, 1000) < 0) return failed((DWORD)WSAGetLastError());
        } else return n < 0 ? (int32_t)n : -E_IO;
    }
    return 0;
}

int64_t plat_tty_ask(int32_t in_fd, int32_t out_fd, const uint8_t *query, size_t len, uint8_t end, uint8_t *out, size_t cap,
                     uint32_t timeout_ms) {
    Fd *in = fd_of(in_fd), *to = fd_of(out_fd);
    DWORD before_in, before_out;
    if (!in || !to || !GetConsoleMode(in->in, &before_in) || !GetConsoleMode(to->out, &before_out)) return -E_BADF;
    HANDLE keys = in->in, screen = to->out;
    SetConsoleMode(keys, RAW_IN);
    SetConsoleMode(screen, RAW_OUT);
    size_t got = 0;
    if (plat_write_all(out_fd, query, len) == 0) {
        for (double until = web_now_ms() + timeout_ms; got < cap;) {
            int64_t n = plat_read(in_fd, out + got, cap - got);
            if (n == 0) break;
            if (n > 0) got += (size_t)n;
            if (got && out[got - 1] == end) break;
            double left = until - web_now_ms();
            if (left <= 0 || (n < 0 && WaitForSingleObject(keys, (DWORD)left + 1) != WAIT_OBJECT_0)) break;
        }
    }
    SetConsoleMode(screen, before_out);
    SetConsoleMode(keys, before_in);
    return (int64_t)got;
}

// ---- the crash reset

static std::string crash_bytes, crash_note;
static std::wstring owned_files[PLAT_OWNED_SLOTS];

// A shared memory object goes with the process, so only files are kept.
void plat_crash_owned(uint32_t slot, uint32_t shm, const uint8_t *name, size_t len) {
    if (slot < PLAT_OWNED_SLOTS) owned_files[slot] = shm ? std::wstring() : win_native(name, len);
}

static void reset_terminal() {
    static std::atomic<bool> once;
    if (once.exchange(true)) return;
    for (auto &file : owned_files) {
        if (!file.empty()) DeleteFileW(file.c_str());
    }
    if (!saved) return;
    DWORD n;
    WriteFile(raw_out, crash_bytes.data(), (DWORD)crash_bytes.size(), &n, nullptr);
    give_back();
    WriteFile(raw_out, crash_note.data(), (DWORD)crash_note.size(), &n, nullptr);
}

static LONG WINAPI on_crash(EXCEPTION_POINTERS *what) {
    (void)what;
    reset_terminal();
    return EXCEPTION_CONTINUE_SEARCH;
}

static void on_abort(int signo) {
    (void)signo;
    reset_terminal();
}

// posix.h has it, and so does the plat.h of the Rust port.
extern "C" void plat_crash_note(const char *text) { crash_note = std::string("terminal-markdown-render: ") + text + "\r\n"; }

void plat_crash_reset(int32_t fd, const uint8_t *reset, size_t len) {
    (void)fd;
    crash_bytes.assign((const char *)reset, len);
    SetUnhandledExceptionFilter(on_crash);
    signal(SIGABRT, on_abort);
}

// ------------------------------------------------------------------ shared memory and temporary files

// A mapping lives as long as a handle to it, so each stays open until plat_shm_unlink. The peek thread makes them too.
struct Shared {
    std::string name;
    HANDLE mapping;
};
static std::vector<Shared> shared;
// Elsewhere the terminal removes an object it read. Here the oldest go when there are more than the runtime can have
// under way.
constexpr size_t SHARED_KEPT = 2 * PLAT_OWNED_SLOTS;
static SRWLOCK shared_lock = SRWLOCK_INIT;

int32_t plat_shm_unlink(const uint8_t *name, size_t name_len) {
    std::string n((const char *)name, name_len);
    int32_t rc = -E_NOENT;
    AcquireSRWLockExclusive(&shared_lock);
    for (size_t i = 0; i < shared.size(); i++) {
        if (shared[i].name != n) continue;
        CloseHandle(shared[i].mapping);
        shared.erase(shared.begin() + (ptrdiff_t)i);
        rc = 0;
        break;
    }
    ReleaseSRWLockExclusive(&shared_lock);
    return rc;
}

int32_t plat_shm_put(const uint8_t *name, size_t name_len, const uint8_t *data, size_t len) {
    if (!name_len || name_len >= 64 || memchr(name, 0, name_len) || memchr(name, '\\', name_len)) return -E_NAMETOOLONG;
    plat_shm_unlink(name, name_len);
    std::wstring wide = win_wide((const char *)name, name_len);
    HANDLE m = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, (DWORD)((uint64_t)len >> 32), (DWORD)len, wide.c_str());
    if (!m) return failed();
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        CloseHandle(m);
        return -E_EXIST;
    }
    void *view = MapViewOfFile(m, FILE_MAP_WRITE, 0, 0, len);
    if (!view) {
        int32_t rc = failed();
        CloseHandle(m);
        return rc;
    }
    memcpy(view, data, len);
    UnmapViewOfFile(view);
    AcquireSRWLockExclusive(&shared_lock);
    shared.push_back({std::string((const char *)name, name_len), m});
    if (shared.size() > SHARED_KEPT) {
        CloseHandle(shared.front().mapping);
        shared.erase(shared.begin());
    }
    ReleaseSRWLockExclusive(&shared_lock);
    return 0;
}

static std::wstring random_name() {
    static const wchar_t letters[] = L"abcdefghijklmnopqrstuvwxyz0123456789";
    static uint64_t state;
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    state = (state ^ (uint64_t)now.QuadPart ^ ((uint64_t)GetCurrentProcessId() << 32)) * 0x9E3779B97F4A7C15ull;
    std::wstring out;
    uint64_t v = state ^ (state >> 31);
    for (int i = 0; i < 6; i++, v /= 36) out += letters[v % 36];
    return out;
}

static int32_t write_file(HANDLE file, const uint8_t *data, size_t len) {
    for (size_t at = 0; at < len;) {
        DWORD n = 0, want = (DWORD)(len - at < (1u << 30) ? len - at : 1u << 30);
        if (!WriteFile(file, data + at, want, &n, nullptr)) return failed();
        at += n;
    }
    return 0;
}

int32_t plat_temp_put(const uint8_t *data, size_t len, uint8_t *path_out, size_t cap) {
    wchar_t dir[MAX_PATH + 1], longer[4096];
    if (!GetTempPathW(MAX_PATH + 1, dir)) return failed();
    // Terminals compare the folder with the full name of theirs, and TEMP may hold a short one such as RUNNER~1.
    DWORD n = GetLongPathNameW(dir, longer, 4096);
    std::wstring base = n && n < 4096 ? longer : dir;
    for (int i = 0; i < 100; i++) {
        std::wstring path = base + L"tmdr-tty-graphics-protocol-" + random_name();
        // Temporary: the pixels stay in memory unless it runs short.
        HANDLE h = CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, CREATE_NEW, FILE_ATTRIBUTE_TEMPORARY, nullptr);
        if (h == INVALID_HANDLE_VALUE) {
            if (GetLastError() == ERROR_FILE_EXISTS) continue;
            return failed();
        }
        int32_t rc = write_file(h, data, len);
        CloseHandle(h);
        std::string utf8 = win_utf8(path);
        if (rc == 0 && utf8.size() > cap) rc = -E_NAMETOOLONG;
        if (rc != 0) {
            DeleteFileW(path.c_str());
            return rc;
        }
        memcpy(path_out, utf8.data(), utf8.size());
        return (int32_t)utf8.size();
    }
    return -E_EXIST;
}

// ------------------------------------------------------------------ files

static double ms_of(LARGE_INTEGER t) { return (double)(t.QuadPart - 116444736000000000ll) / 1e4; }

static HANDLE open_to_look(const std::wstring &path, bool follow) {
    return CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES, SHARE_ALL, nullptr, OPEN_EXISTING,
                       FILE_FLAG_BACKUP_SEMANTICS | (follow ? 0 : FILE_FLAG_OPEN_REPARSE_POINT), nullptr);
}

int32_t plat_stat(const uint8_t *path, size_t len, uint32_t follow, PlatStat *out) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    Handle f(open_to_look(p, follow != 0));
    if (!f) {
        DWORD error = GetLastError();
        // A Unix socket is a reparse point that only opens as itself.
        if (error != ERROR_CANT_ACCESS_FILE || !follow) return missing(p, error);
        int32_t rc = plat_stat(path, len, 0, out);
        return rc != 0 || (out->mode & 0xF000) == 0xC000 ? rc : -E_NOENT;
    }
    *out = {};
    out->nlink = 1;
    if (GetFileType(f.h) != FILE_TYPE_DISK) {
        out->mode = 0x2000 | 0600;  // NUL, CON and their kind
        return 0;
    }
    BY_HANDLE_FILE_INFORMATION info;
    FILE_BASIC_INFO basic;
    FILE_ATTRIBUTE_TAG_INFO tag = {};
    if (!GetFileInformationByHandle(f.h, &info) || !GetFileInformationByHandleEx(f.h, FileBasicInfo, &basic, sizeof basic)) return failed();
    if (!follow) GetFileInformationByHandleEx(f.h, FileAttributeTagInfo, &tag, sizeof tag);
    bool dir = info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY, readonly = info.dwFileAttributes & FILE_ATTRIBUTE_READONLY;
    uint32_t kind = dir ? 0x4000 : 0x8000;
    if (tag.ReparseTag == IO_REPARSE_TAG_SYMLINK || tag.ReparseTag == IO_REPARSE_TAG_MOUNT_POINT) kind = 0xA000;
    if (tag.ReparseTag == IO_REPARSE_TAG_AF_UNIX) kind = 0xC000;
    // Windows has access lists, not modes. These say what the owner may do.
    out->mode = kind | (dir ? 0700u : readonly ? 0400u : 0600u);
    out->dev = info.dwVolumeSerialNumber;
    out->ino = (uint64_t)info.nFileIndexHigh << 32 | info.nFileIndexLow;
    out->nlink = info.nNumberOfLinks;
    out->size = (uint64_t)info.nFileSizeHigh << 32 | info.nFileSizeLow;
    out->mtime_ms = ms_of(basic.LastWriteTime);
    out->ctime_ms = ms_of(basic.ChangeTime);
    out->birthtime_ms = ms_of(basic.CreationTime);
    return 0;
}

int64_t plat_realpath(const uint8_t *path, size_t len, uint8_t *out, size_t cap) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    Handle f(open_to_look(p, true));
    if (!f) return missing(p, GetLastError());
    std::wstring real(32768, L'\0');
    DWORD n = GetFinalPathNameByHandleW(f.h, real.data(), (DWORD)real.size(), FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (!n || n >= real.size()) return failed();
    real.resize(n);
    return answer(posix(real), out, cap);
}

int64_t plat_readdir(const uint8_t *path, size_t len, uint8_t *out, size_t cap) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    DWORD a = GetFileAttributesW(p.c_str());
    if (a == INVALID_FILE_ATTRIBUTES) return missing(p, GetLastError());
    if (!(a & FILE_ATTRIBUTE_DIRECTORY)) return -E_NOTDIR;
    WIN32_FIND_DATAW e;
    HANDLE d = FindFirstFileExW((p + L"\\*").c_str(), FindExInfoBasic, &e, FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH);
    if (d == INVALID_HANDLE_VALUE) return failed();
    size_t at = 0;
    bool small = false;
    do {
        if (!wcscmp(e.cFileName, L".") || !wcscmp(e.cFileName, L"..")) continue;
        std::string name = win_utf8(e.cFileName, wcslen(e.cFileName));
        if (at + name.size() + 1 > cap) small = true;
        else memcpy(out + at, name.c_str(), name.size() + 1);
        at += name.size() + 1;
    } while (!small && FindNextFileW(d, &e));
    FindClose(d);
    return small ? -E_RANGE : (int64_t)at;
}

// What mode 0700 means here: this account, administrators and the system, whatever the parent folder allows.
static SECURITY_ATTRIBUTES *only_me() {
    static SECURITY_ATTRIBUTES attributes = {sizeof attributes, nullptr, FALSE};
    if (attributes.lpSecurityDescriptor) return &attributes;
    HANDLE token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return nullptr;
    alignas(TOKEN_USER) uint8_t user[256];
    DWORD n;
    LPWSTR sid = nullptr;
    if (GetTokenInformation(token, TokenUser, user, sizeof user, &n) && ConvertSidToStringSidW(((TOKEN_USER *)user)->User.Sid, &sid)) {
        std::wstring list = std::wstring(L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;") + sid + L")";
        ConvertStringSecurityDescriptorToSecurityDescriptorW(list.c_str(), SDDL_REVISION_1, &attributes.lpSecurityDescriptor, nullptr);
        LocalFree(sid);
    }
    CloseHandle(token);
    return attributes.lpSecurityDescriptor ? &attributes : nullptr;
}

int32_t plat_mkdir_all(const uint8_t *path, size_t len, uint32_t mode) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    while (p.size() > 3 && p.back() == L'\\') p.pop_back();
    SECURITY_ATTRIBUTES *who = mode & 077 ? nullptr : only_me();
    if (CreateDirectoryW(p.c_str(), who)) return 0;
    DWORD error = GetLastError();
    if (error == ERROR_PATH_NOT_FOUND) {
        size_t up = p.find_last_of(L'\\');
        if (up == std::wstring::npos || up <= 2) return -E_NOENT;
        std::string parent = win_utf8(p.substr(0, up));
        int32_t rc = plat_mkdir_all((const uint8_t *)parent.data(), parent.size(), mode);
        if (rc != 0) return rc == -E_EXIST ? -E_NOTDIR : rc;
        if (CreateDirectoryW(p.c_str(), who)) return 0;
        error = GetLastError();
    }
    DWORD a = GetFileAttributesW(p.c_str());
    if (a == INVALID_FILE_ATTRIBUTES) return failed(error);
    return a & FILE_ATTRIBUTE_DIRECTORY ? 0 : -E_EXIST;
}

int32_t plat_unlink(const uint8_t *path, size_t len) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    if (DeleteFileW(p.c_str())) return 0;
    DWORD error = GetLastError(), a = GetFileAttributesW(p.c_str());
    if (error == ERROR_ACCESS_DENIED && a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY)) return -E_PERM;
    return missing(p, error);
}

int32_t plat_rmdir(const uint8_t *path, size_t len) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    return RemoveDirectoryW(p.c_str()) ? 0 : missing(p, GetLastError());
}

int32_t plat_write_path(const uint8_t *path, size_t len, const uint8_t *data, size_t data_len) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    Handle f(CreateFileW(p.c_str(), GENERIC_WRITE, SHARE_ALL, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
    return f ? write_file(f.h, data, data_len) : missing(p, GetLastError());
}

int32_t plat_access(const uint8_t *path, size_t len, int32_t mode) {
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    DWORD a = GetFileAttributesW(p.c_str());
    if (a == INVALID_FILE_ATTRIBUTES) return missing(p, GetLastError());
    if ((mode & 2) && (a & FILE_ATTRIBUTE_READONLY) && !(a & FILE_ATTRIBUTE_DIRECTORY)) return -E_ACCES;
    DWORD type;
    // Windows runs what its name says it can, so for 1 (X_OK) the file must be a program or have such a name.
    if ((mode & 1) && !(a & FILE_ATTRIBUTE_DIRECTORY) && !GetBinaryTypeW(p.c_str(), &type)) {
        size_t dot = p.find_last_of(L'.');
        std::wstring ext = dot == std::wstring::npos ? L"" : p.substr(dot);
        if (_wcsicmp(ext.c_str(), L".cmd") && _wcsicmp(ext.c_str(), L".bat")) return -E_ACCES;
    }
    return 0;
}

int64_t plat_mkdtemp(const uint8_t *prefix, size_t len, uint8_t *out, size_t cap) {
    for (int i = 0; i < 100; i++) {
        std::string path = std::string((const char *)prefix, len) + win_utf8(random_name());
        std::wstring p = win_native((const uint8_t *)path.data(), path.size());
        if (p.empty()) return -E_NOENT;
        if (CreateDirectoryW(p.c_str(), only_me())) return answer(path, out, cap);
        if (GetLastError() != ERROR_ALREADY_EXISTS) return missing(p, GetLastError());
    }
    return -E_EXIST;
}

int32_t plat_log_open(const uint8_t *path, size_t len) {
    std::wstring p = win_native(path, len);
    HANDLE h = p.empty() ? INVALID_HANDLE_VALUE : CreateFileW(p.c_str(), GENERIC_WRITE, SHARE_ALL, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return -1;
    Fd f;
    f.kind = Kind::File;
    f.in = f.out = h;
    return fd_new(f);
}

// ------------------------------------------------------------------ watches

struct Watch {
    OVERLAPPED io = {};
    HANDLE dir = nullptr;
    uint32_t token = 0;
    std::wstring name;  // the one file of the folder that counts; empty: all of them
    bool closed = false;
    alignas(DWORD) uint8_t changes[16384];
};

static std::vector<Watch *> watches;

static bool look(Watch *w);

// Runs on the main thread, inside an alertable wait.
static void CALLBACK changed(DWORD error, DWORD bytes, OVERLAPPED *io) {
    Watch *w = (Watch *)io->hEvent;
    if (w->closed) {
        CloseHandle(w->dir);
        delete w;
        return;
    }
    // Too much at once to list, or the folder is gone: something changed either way.
    bool mine = w->name.empty() || error != 0 || bytes == 0;
    for (DWORD at = 0; !mine;) {
        auto *c = (FILE_NOTIFY_INFORMATION *)(w->changes + at);
        std::wstring name(c->FileName, c->FileNameLength / sizeof(wchar_t));
        // A change through a short name, such as LONGNA~1.MD, cannot be told apart.
        mine = !_wcsicmp(name.c_str(), w->name.c_str()) || name.find(L'~') != std::wstring::npos;
        if (!c->NextEntryOffset) break;
        at += c->NextEntryOffset;
    }
    if (mine) web_push_event(WEB_EV_PATH_CHANGED, 0, w->token, 0, 0, nullptr, 0);
    if (error == 0) look(w);
}

static bool look(Watch *w) {
    w->io = {};
    w->io.hEvent = (HANDLE)w;  // free for the caller's use with a completion routine
    return ReadDirectoryChangesW(w->dir, w->changes, sizeof w->changes, FALSE,
                                 FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_ATTRIBUTES | FILE_NOTIFY_CHANGE_SIZE |
                                     FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_CREATION,
                                 nullptr, &w->io, changed) != 0;
}

int32_t plat_watch_path(const uint8_t *path, size_t len, uint32_t token) {
    plat_unwatch_path(token);
    std::wstring p = win_native(path, len);
    if (p.empty()) return -E_NOENT;
    DWORD a = GetFileAttributesW(p.c_str());
    if (a == INVALID_FILE_ATTRIBUTES) return missing(p, GetLastError());
    auto w = std::make_unique<Watch>();
    // Windows watches folders only.
    if (!(a & FILE_ATTRIBUTE_DIRECTORY)) {
        size_t slash = p.find_last_of(L'\\');
        w->name = p.substr(slash + 1);
        p.resize(slash + 1);
    }
    w->token = token;
    w->dir = CreateFileW(p.c_str(), FILE_LIST_DIRECTORY, SHARE_ALL, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, nullptr);
    if (w->dir == INVALID_HANDLE_VALUE) return failed();
    if (!look(w.get())) {
        int32_t rc = failed();
        CloseHandle(w->dir);
        return rc;
    }
    watches.push_back(w.release());
    return 0;
}

void plat_unwatch_path(uint32_t token) {
    for (size_t i = 0; i < watches.size(); i++) {
        Watch *w = watches[i];
        if (w->token != token) continue;
        watches.erase(watches.begin() + (ptrdiff_t)i);
        w->closed = true;
        // The system still writes to `changes` until `changed` runs once more, which frees it. With nothing under way
        // it never runs.
        if (!CancelIoEx(w->dir, &w->io) && GetLastError() == ERROR_NOT_FOUND && HasOverlappedIoCompleted(&w->io) && w->io.Internal != 0) {
            CloseHandle(w->dir);
            delete w;
        }
        return;
    }
}

// ------------------------------------------------------------------ Unix sockets

static bool sockets_up() {
    static WSADATA data;
    static int rc = WSAStartup(MAKEWORD(2, 2), &data);
    return rc == 0;
}

static int32_t address_of(const uint8_t *path, size_t len, sockaddr_un *a) {
    std::string p = win_utf8(win_native(path, len));
    *a = {};
    a->sun_family = AF_UNIX;
    if (p.empty() || p.size() >= sizeof a->sun_path) return -E_NAMETOOLONG;
    memcpy(a->sun_path, p.data(), p.size());
    return 0;
}

static int32_t socket_fd(SOCKET s) {
    u_long on = 1;
    ioctlsocket(s, FIONBIO, &on);
    SetHandleInformation((HANDLE)s, HANDLE_FLAG_INHERIT, 0);
    Fd f;
    f.kind = Kind::Socket;
    f.socket = s;
    return fd_new(f);
}

static int32_t unix_socket(const uint8_t *path, size_t len, bool serve) {
    sockaddr_un a;
    int32_t rc = address_of(path, len, &a);
    if (rc != 0) return rc;
    if (!sockets_up()) return -E_IO;
    SOCKET s = socket(AF_UNIX, SOCK_STREAM, 0);
    if (s == INVALID_SOCKET) return failed((DWORD)WSAGetLastError());
    bool ok = serve ? bind(s, (sockaddr *)&a, sizeof a) == 0 && listen(s, 64) == 0 : connect(s, (sockaddr *)&a, sizeof a) == 0;
    if (!ok) {
        DWORD error = (DWORD)WSAGetLastError();
        closesocket(s);
        // Nothing at the path is an unreachable network to Windows.
        if (!serve && GetFileAttributesW(win_native(path, len).c_str()) == INVALID_FILE_ATTRIBUTES) return -E_NOENT;
        return failed(error);
    }
    return socket_fd(s);
}

int32_t plat_unix_listen(const uint8_t *path, size_t len) { return unix_socket(path, len, true); }
int32_t plat_unix_connect(const uint8_t *path, size_t len) { return unix_socket(path, len, false); }

int32_t plat_unix_accept(int32_t fd) {
    Fd *f = fd_of(fd);
    if (!f || f->kind != Kind::Socket) return -E_BADF;
    SOCKET s = accept(f->socket, nullptr, nullptr);
    if (s == INVALID_SOCKET) return failed((DWORD)WSAGetLastError());
    // It starts with the listener's event, which would tell of it before anybody watches it.
    WSAEventSelect(s, nullptr, 0);
    return socket_fd(s);
}

// ------------------------------------------------------------------ processes

int32_t plat_pid(void) { return (int32_t)GetCurrentProcessId(); }

// A process keeps its parent's number here when the parent ends. Then this answers 1, as elsewhere.
int32_t plat_ppid(void) {
    static HANDLE parent;
    static int32_t number;
    if (!number) {
        number = 1;
        Handle all(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
        PROCESSENTRY32W e = {};
        e.dwSize = sizeof e;
        for (BOOL more = all && Process32FirstW(all.h, &e); more; more = Process32NextW(all.h, &e)) {
            if (e.th32ProcessID == GetCurrentProcessId()) number = (int32_t)e.th32ParentProcessID;
        }
        parent = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)number);
        // Another process may have the number by now: a parent is older than its child.
        FILETIME mine, theirs, x, y, z;
        if (parent && GetProcessTimes(GetCurrentProcess(), &mine, &x, &y, &z) && GetProcessTimes(parent, &theirs, &x, &y, &z) && CompareFileTime(&theirs, &mine) > 0) number = 1;
    }
    return parent && WaitForSingleObject(parent, 0) == WAIT_OBJECT_0 ? 1 : number;
}

int32_t plat_alive(int32_t pid) {
    if (pid <= 0) return 0;
    Handle p(OpenProcess(SYNCHRONIZE, FALSE, (DWORD)pid));
    if (!p) return GetLastError() == ERROR_ACCESS_DENIED;
    return WaitForSingleObject(p.h, 0) == WAIT_TIMEOUT;
}

int64_t plat_hostname(uint8_t *out, size_t cap) {
    wchar_t name[256];
    DWORD n = 256;
    if (!GetComputerNameExW(ComputerNameDnsHostname, name, &n)) return failed();
    std::string text = win_utf8(name, n);
    if (text.size() > cap) text.resize(cap);
    return answer(text, out, cap);
}

void plat_sleep_ms(uint32_t ms) { Sleep(ms); }

double plat_cpu_ms(void) {
    FILETIME made, ended, kernel, user;
    if (!GetThreadTimes(GetCurrentThread(), &made, &ended, &kernel, &user)) return 0;
    ULARGE_INTEGER k = {{kernel.dwLowDateTime, kernel.dwHighDateTime}}, u = {{user.dwLowDateTime, user.dwHighDateTime}};
    return (double)(k.QuadPart + u.QuadPart) / 1e4;
}

// ------------------------------------------------------------------ desktop

bool win_has_desktop(void) {
    static int known = -1;
    if (known >= 0) return known;
    USEROBJECTFLAGS f = {};
    DWORD n;
    bool visible = GetUserObjectInformationW(GetProcessWindowStation(), UOI_FLAGS, &f, sizeof f, &n) && (f.dwFlags & WSF_VISIBLE);
    known = visible && !GetEnvironmentVariableW(L"SSH_CONNECTION", nullptr, 0);
    return known;
}

// -1 is "not here": the runtime asks the terminal instead (OSC 52).
int32_t plat_clipboard_write(const uint8_t *text, size_t len) {
    if (!win_has_desktop()) return -1;
    static HWND owner = CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, nullptr, nullptr);
    std::wstring wide = win_wide((const char *)text, len);
    HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, (wide.size() + 1) * sizeof(wchar_t));
    if (!memory) return -1;
    memcpy(GlobalLock(memory), wide.c_str(), (wide.size() + 1) * sizeof(wchar_t));
    GlobalUnlock(memory);
    bool open = false;
    // Whoever else has it open lets go of it soon.
    for (int i = 0; !open && i < 10; i++) {
        if (i) Sleep(10);
        open = OpenClipboard(owner);
    }
    bool ok = open && EmptyClipboard() && SetClipboardData(CF_UNICODETEXT, memory);
    if (open) CloseClipboard();
    if (!ok) GlobalFree(memory);
    return ok ? 0 : -1;
}

int32_t plat_open_url(const uint8_t *url, size_t len) {
    std::wstring u = win_wide((const char *)url, len);
    // The shell would run a program or a script of that name just as well.
    bool web = !_wcsnicmp(u.c_str(), L"http://", 7) || !_wcsnicmp(u.c_str(), L"https://", 8) || !_wcsnicmp(u.c_str(), L"mailto:", 7);
    if (!web || memchr(url, 0, len) || !win_has_desktop()) return -1;
    return (INT_PTR)ShellExecuteW(nullptr, L"open", u.c_str(), nullptr, nullptr, SW_SHOWNORMAL) > 32 ? 0 : -1;
}

int32_t plat_reveal(const uint8_t *path, size_t len) {
    std::wstring p = win_native(path, len);
    if (p.empty() || !win_has_desktop()) return -1;
    PIDLIST_ABSOLUTE item = nullptr;
    if (FAILED(SHParseDisplayName(p.c_str(), nullptr, &item, 0, nullptr))) return -1;
    HRESULT hr = SHOpenFolderAndSelectItems(item, 0, nullptr, 0);
    CoTaskMemFree(item);
    return SUCCEEDED(hr) ? 0 : -1;
}

// No console tells the scale of the window it is in. The terminal was just typed into, so it is the window in front.
double plat_display_scale(void) {
    if (!win_has_desktop()) return 1;
    DPI_AWARENESS_CONTEXT before = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    HWND front = GetForegroundWindow();
    HMONITOR monitor = MonitorFromWindow(front, MONITOR_DEFAULTTOPRIMARY);
    UINT dpi = front ? GetDpiForWindow(front) : GetDpiForSystem();
    (void)monitor;
    SetThreadDpiAwarenessContext(before);
    return dpi ? dpi / 96.0 : 1;
}
