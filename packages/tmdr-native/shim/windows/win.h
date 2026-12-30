// What the files of the Windows shim need of each other: loop.cpp (the message loop and what wakes it), plat.cpp (the
// console, files, watches, processes) and web.cpp (WebView2).
#ifndef TMDR_WIN_H
#define TMDR_WIN_H

#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <windows.h>

#include <functional>
#include <string>

extern "C" {
#include "../events.h"
#include "../plat.h"
#include "../web.h"
}

std::wstring win_wide(const char *utf8, size_t len);
std::string win_utf8(const wchar_t *text, size_t len);
inline std::string win_utf8(const std::wstring &s) { return win_utf8(s.data(), s.size()); }

// The full Windows path of one of the runtime's; empty when it holds a NUL.
std::wstring win_native(const uint8_t *path, size_t len);

// ---- loop.cpp

// Runs the message loop until `done` or for `timeout_ms`; false when the time was up first.
bool win_run_until(const bool &done, uint32_t timeout_ms);
// Runs `task` on the main thread, from any thread.
void win_post(std::function<void()> task);

// ---- plat.cpp: what web_wait waits for besides window messages

// The handles that end a wait, at most WIN_SOURCES.
enum { WIN_SOURCES = 3 };
DWORD win_sources(HANDLE *out);
// Takes what the console and the signals have, and says what it means as events.
void win_poll_sources(void);
// Whether `fd` has something to read now.
bool win_readable(int32_t fd);
// `fd` is watched: a socket then ends waits.
int32_t win_watch(int32_t fd, bool on);
// Whether this process may show things: false in a service and over SSH.
bool win_has_desktop(void);

#endif
