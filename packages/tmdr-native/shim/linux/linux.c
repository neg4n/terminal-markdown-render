// plat.h on Linux: what posix.c does not do. Nothing here talks to a display server. The terminal does that, so tmdr is
// the same under Wayland, X11 and XWayland, on a console and over SSH.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <time.h>
#include <unistd.h>

#include <gio/gio.h>
#include <glib-unix.h>

#include "posix.h"
#include "web.h"

int32_t plat_failed(int error) {
    switch (error) {
    case EAGAIN: return -35;
    case EADDRINUSE: return -48;
    case ECONNREFUSED: return -61;
    case ELOOP: return -62;
    case ENAMETOOLONG: return -63;
    case ENOTEMPTY: return -66;
    default: return -error;
    }
}

// ------------------------------------------------------------------ desktop

// "Not here": the runtime asks the terminal instead (OSC 52), which knows its display server.
int32_t plat_clipboard_write(const uint8_t *text, size_t len) {
    (void)text;
    (void)len;
    return -1;
}

// Without a desktop xdg-open would start a browser made for the terminal, inside this one.
static bool has_desktop(void) {
    const char *x = g_getenv("DISPLAY"), *w = g_getenv("WAYLAND_DISPLAY");
    return (x && *x) || (w && *w);
}

int32_t plat_open_url(const uint8_t *url, size_t len) {
    if (!has_desktop() || memchr(url, 0, len)) return -1;
    char *text = g_strndup((const char *)url, len);
    char *argv[] = {"xdg-open", text, NULL};
    // The socket is this preview's terminal. A tmdr that runs in a terminal opened from here has its own.
    char **env = g_environ_unsetenv(g_get_environ(), "PIXEL_TERMINAL_STREAM");
    gboolean ok = g_spawn_async(NULL, argv, env, G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL,
                                NULL, NULL, NULL, NULL);
    g_strfreev(env);
    g_free(text);
    return ok ? 0 : -1;
}

int32_t plat_reveal(const uint8_t *path, size_t len) {
    if (!has_desktop() || memchr(path, 0, len)) return -1;
    // Kept, because the bus drops the call when its sender leaves before the file manager has started.
    static GDBusConnection *bus;
    if (bus && g_dbus_connection_is_closed(bus)) g_clear_object(&bus);
    if (!bus) {
        bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
        if (!bus) return -1;
        // By default the end of the session bus ends the process.
        g_dbus_connection_set_exit_on_close(bus, FALSE);
    }
    char *text = g_strndup((const char *)path, len);
    char *uri = g_filename_to_uri(text, NULL, NULL);
    if (uri) {
        const char *uris[] = {uri, NULL};
        g_dbus_connection_call(bus, "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1",
                               "org.freedesktop.FileManager1", "ShowItems", g_variant_new("(^ass)", uris, ""), NULL,
                               G_DBUS_CALL_FLAGS_NONE, -1, NULL, NULL, NULL);
    }
    g_free(uri);
    g_free(text);
    return uri ? 0 : -1;
}

// The scale from the height of the terminal's cells in device pixels. Wayland tells no program where another's window
// is, XWayland may scale behind the terminal's back, and SSH has no display. The cells are right in all three: they
// are what the person reads. A cell of 19 pixels counts as 1. A bit more than a whole scale is that scale with a bigger
// font, and only a whole one moves frames by rows (App.whole_scale); what lies between goes in steps of 1/4.
double plat_display_scale(uint32_t rows, uint32_t px_h) {
    if (rows == 0 || px_h == 0) return 1;
    double scale = CLAMP((double)px_h / rows / 19.0, 1, 4), whole = floor(scale + 0.1 * ceil(scale));
    return scale <= whole * 1.2 ? whole : round(scale * 4) / 4;
}

// ------------------------------------------------------------------ watches

typedef struct {
    int wd;
    uint32_t token;
} Watch;

static int inotify_fd = -1;
static GArray *watches;

static gboolean paths_changed(int fd, GIOCondition condition, gpointer data) {
    (void)condition;
    (void)data;
    _Alignas(struct inotify_event) char buf[8192];
    ssize_t n;
    while ((n = read(fd, buf, sizeof buf)) > 0) {
        for (char *at = buf; at < buf + n;) {
            struct inotify_event *e = (struct inotify_event *)at;
            at += sizeof *e + e->len;
            if (e->mask & IN_IGNORED) continue;
            // One path under two tokens is one inotify watch.
            for (guint i = 0; i < watches->len; i++) {
                Watch w = g_array_index(watches, Watch, i);
                if (w.wd == e->wd || (e->mask & IN_Q_OVERFLOW)) web_push_event(WEB_EV_PATH_CHANGED, 0, w.token, e->mask, 0, NULL, 0);
            }
        }
    }
    return G_SOURCE_CONTINUE;
}

int32_t plat_watch_path(const uint8_t *path, size_t len, uint32_t token) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    if (inotify_fd < 0) {
        inotify_fd = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
        if (inotify_fd < 0) return plat_failed(errno);
        watches = g_array_new(FALSE, FALSE, sizeof(Watch));
        g_unix_fd_add(inotify_fd, G_IO_IN, paths_changed, NULL);
    }
    plat_unwatch_path(token);
    int wd = inotify_add_watch(inotify_fd, p, IN_MODIFY | IN_ATTRIB | IN_CLOSE_WRITE | IN_CREATE | IN_DELETE | IN_MOVE |
                                                  IN_DELETE_SELF | IN_MOVE_SELF);
    if (wd < 0) return plat_failed(errno);
    Watch w = {wd, token};
    g_array_append_val(watches, w);
    return 0;
}

void plat_unwatch_path(uint32_t token) {
    int wd = -1;
    for (guint i = 0; watches && i < watches->len; i++) {
        if (g_array_index(watches, Watch, i).token != token) continue;
        wd = g_array_index(watches, Watch, i).wd;
        g_array_remove_index_fast(watches, i);
        break;
    }
    if (wd < 0) return;
    for (guint i = 0; i < watches->len; i++) {
        if (g_array_index(watches, Watch, i).wd == wd) return;
    }
    inotify_rm_watch(inotify_fd, wd);
}

// The handler writes the signal's number to `signal_pipe`, which the main loop reads. One that ends the app also goes
// to `quit_pipe`, which nobody empties: a write that holds the main thread sees it there.
static int signal_pipe[2] = {-1, -1}, quit_pipe[2] = {-1, -1};
static volatile sig_atomic_t quit_signal;
static uint32_t signal_tokens[NSIG];

static void on_signal(int signo) {
    int kept = errno;
    uint8_t byte = (uint8_t)signo;
    ssize_t w = write(signal_pipe[1], &byte, 1);
    if (signo != SIGWINCH) {
        quit_signal = signo;
        w = write(quit_pipe[1], &byte, 1);
    }
    (void)w;
    errno = kept;
}

static gboolean signals_came(int fd, GIOCondition condition, gpointer data) {
    (void)condition;
    (void)data;
    uint8_t signo;
    while (read(fd, &signo, 1) == 1) web_push_event(WEB_EV_SIGNAL, 0, signal_tokens[signo], signo, 0, NULL, 0);
    return G_SOURCE_CONTINUE;
}

int32_t plat_watch_signal(int32_t signo, uint32_t token) {
    if (signo <= 0 || signo >= NSIG) return plat_failed(EINVAL);
    if (signal_pipe[0] < 0) {
        if (pipe2(signal_pipe, O_NONBLOCK | O_CLOEXEC) != 0 || pipe2(quit_pipe, O_NONBLOCK | O_CLOEXEC) != 0) return plat_failed(errno);
        g_unix_fd_add(signal_pipe[0], G_IO_IN, signals_came, NULL);
    }
    signal_tokens[signo] = token;
    struct sigaction sa = {.sa_handler = on_signal, .sa_flags = SA_RESTART};
    return sigaction(signo, &sa, NULL) == 0 ? 0 : plat_failed(errno);
}

// ------------------------------------------------------------------ writes that wait

// The app was told to end while the terminal took nothing: nothing waits for the terminal any more.
static bool write_given_up;

// How long a write still waits for the terminal once a signal asked the app to end.
#define QUIT_GRACE_MS 500

// A terminal that takes nothing for a while is slow, not gone: one that is gone fails the write. Only a parent that is
// gone, or a signal to end, stops the wait. The parent may be replaced by any process that adopts orphans, not only 1.
bool plat_wait_writable(int32_t fd) {
    static pid_t parent;
    if (!parent) parent = getppid();
    double give_up_at = 0;
    while (!write_given_up) {
        struct pollfd fds[2] = {{fd, POLLOUT, 0}, {give_up_at ? -1 : quit_pipe[0], POLLIN, 0}};
        double ms = give_up_at ? MAX(give_up_at - web_now_ms(), 0) : 1000;
        int n = poll(fds, 2, (int)ms);
        if (n < 0 && errno != EINTR) return false;
        if (n > 0 && fds[0].revents) return true;
        if (n > 0) give_up_at = web_now_ms() + QUIT_GRACE_MS;
        else if (n == 0 && (give_up_at || getppid() != parent)) write_given_up = true;
    }
    return false;
}

bool plat_gave_up_writing(void) { return write_given_up; }

int32_t plat_write_ended_by(void) { return write_given_up ? quit_signal : 0; }
