// plat.h on macOS.
#import <AppKit/AppKit.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <sys/un.h>
#include <dirent.h>
#include <termios.h>
#include <unistd.h>

#include "plat.h"
#include "web.h"

static NSString *str_of(const uint8_t *p, size_t n) {
    if (!n) return @"";
    return [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding] ?: @"";
}

// A NUL-terminated copy of (p, n) in buf, or NULL when it does not fit or holds a NUL.
static const char *cpath(char *buf, size_t cap, const uint8_t *p, size_t n) {
    if (n >= cap || memchr(p, 0, n)) return NULL;
    memcpy(buf, p, n);
    buf[n] = 0;
    return buf;
}

// ------------------------------------------------------------------ desktop

int32_t plat_clipboard_write(const uint8_t *text, size_t len) {
    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        [pb clearContents];
        return [pb setString:str_of(text, len) forType:NSPasteboardTypeString] ? 0 : -1;
    }
}

int32_t plat_open_url(const uint8_t *url, size_t len) {
    @autoreleasepool {
        NSURL *u = [NSURL URLWithString:str_of(url, len)];
        if (!u) return -EINVAL;
        return [[NSWorkspace sharedWorkspace] openURL:u] ? 0 : -1;
    }
}

int32_t plat_reveal(const uint8_t *path, size_t len) {
    @autoreleasepool {
        NSURL *u = [NSURL fileURLWithPath:str_of(path, len)];
        [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[ u ]];
        return 0;
    }
}

static pid_t parent_of(pid_t pid) {
    struct kinfo_proc info;
    size_t size = sizeof info;
    int mib[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, pid};
    if (sysctl(mib, 4, &info, &size, NULL, 0) != 0 || size == 0) return 0;
    return info.kp_eproc.e_ppid;
}

// The backing scale of the display under the terminal window: the first on-screen window owned by one of this
// process's ancestors. Window bounds and owners need no Screen Recording permission.
double plat_display_scale(void) {
    @autoreleasepool {
        pid_t chain[32];
        int n = 0;
        for (pid_t p = getppid(); p > 1 && n < 32; p = parent_of(p)) chain[n++] = p;
        CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
                                                     kCGNullWindowID);
        double scale = 0;
        if (list) {
            NSArray *windows = (__bridge_transfer NSArray *)list;
            for (int i = 0; i < n && scale == 0; i++) {
                for (NSDictionary *w in windows) {
                    if ([w[(id)kCGWindowOwnerPID] intValue] != chain[i]) continue;
                    if ([w[(id)kCGWindowLayer] intValue] != 0) continue;
                    CGRect r;
                    if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(id)kCGWindowBounds], &r)) continue;
                    // CG has its origin at the top left of the main display; AppKit at the bottom left.
                    CGFloat main_h = NSScreen.screens.firstObject.frame.size.height;
                    NSPoint mid = NSMakePoint(CGRectGetMidX(r), main_h - CGRectGetMidY(r));
                    for (NSScreen *s in NSScreen.screens) {
                        if (NSPointInRect(mid, s.frame)) {
                            scale = s.backingScaleFactor;
                            break;
                        }
                    }
                    if (scale) break;
                }
            }
        }
        if (scale == 0) scale = NSScreen.mainScreen.backingScaleFactor;
        return scale ?: 1;
    }
}

int32_t plat_shm_put(const uint8_t *name, size_t name_len, const uint8_t *data, size_t len) {
    char n[64];
    if (!cpath(n, sizeof n, name, name_len)) return -ENAMETOOLONG;
    shm_unlink(n);
    int fd = shm_open(n, O_CREAT | O_EXCL | O_RDWR, 0600);
    if (fd < 0) return -errno;
    if (ftruncate(fd, (off_t)len) != 0) {
        int e = errno;
        close(fd);
        shm_unlink(n);
        return -e;
    }
    void *m = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (m == MAP_FAILED) {
        shm_unlink(n);
        return -errno;
    }
    memcpy(m, data, len);
    munmap(m, len);
    return 0;
}

int32_t plat_shm_unlink(const uint8_t *name, size_t name_len) {
    char n[64];
    if (!cpath(n, sizeof n, name, name_len)) return -ENAMETOOLONG;
    return shm_unlink(n) == 0 ? 0 : -errno;
}

// Writes data to a fresh file whose name contains tty-graphics-protocol (the terminal deletes it) and returns the
// path's length.
int32_t plat_temp_put(const uint8_t *data, size_t len, uint8_t *path_out, size_t cap) {
    const char *dir = getenv("TMPDIR");
    char tmpl[PATH_MAX];
    snprintf(tmpl, sizeof tmpl, "%s/tmdr-tty-graphics-protocol-XXXXXX", dir && *dir ? dir : "/tmp");
    int fd = mkstemp(tmpl);
    if (fd < 0) return -errno;
    size_t at = 0;
    while (at < len) {
        ssize_t w = write(fd, data + at, len - at);
        if (w < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            close(fd);
            unlink(tmpl);
            return -e;
        }
        at += (size_t)w;
    }
    close(fd);
    size_t n = strlen(tmpl);
    if (n > cap) {
        unlink(tmpl);
        return -ENAMETOOLONG;
    }
    memcpy(path_out, tmpl, n);
    return (int32_t)n;
}

// ------------------------------------------------------------------ watches

static NSMutableDictionary<NSNumber *, dispatch_source_t> *path_watches;

int32_t plat_watch_path(const uint8_t *path, size_t len, uint32_t token) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    int fd = open(p, O_EVTONLY);
    if (fd < 0) return -errno;
    if (!path_watches) path_watches = [NSMutableDictionary new];
    plat_unwatch_path(token);
    unsigned long mask = DISPATCH_VNODE_WRITE | DISPATCH_VNODE_DELETE | DISPATCH_VNODE_RENAME | DISPATCH_VNODE_EXTEND |
                         DISPATCH_VNODE_ATTRIB | DISPATCH_VNODE_LINK | DISPATCH_VNODE_REVOKE;
    dispatch_source_t s = dispatch_source_create(DISPATCH_SOURCE_TYPE_VNODE, (uintptr_t)fd, mask, dispatch_get_main_queue());
    dispatch_source_set_event_handler(s, ^{
      web_push_event(WEB_EV_PATH_CHANGED, 0, token, (uint32_t)dispatch_source_get_data(s), 0, NULL, 0);
    });
    dispatch_source_set_cancel_handler(s, ^{
      close(fd);
    });
    path_watches[@(token)] = s;
    dispatch_resume(s);
    return 0;
}

void plat_unwatch_path(uint32_t token) {
    dispatch_source_t s = path_watches[@(token)];
    if (!s) return;
    [path_watches removeObjectForKey:@(token)];
    dispatch_source_cancel(s);
}

static NSMutableArray *signal_sources;
// Readable once a signal that ends the app came. The main queue cannot say so while a write holds the main thread.
static int quit_queue = -1;

int32_t plat_watch_signal(int32_t signo, uint32_t token) {
    if (!signal_sources) signal_sources = [NSMutableArray new];
    signal(signo, SIG_IGN);
    if (signo != SIGWINCH) {
        if (quit_queue < 0) quit_queue = kqueue();
        struct kevent watch;
        EV_SET(&watch, signo, EVFILT_SIGNAL, EV_ADD, 0, 0, NULL);
        if (quit_queue >= 0) kevent(quit_queue, &watch, 1, NULL, 0, NULL);
    }
    dispatch_source_t s = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, (uintptr_t)signo, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(s, ^{
      web_push_event(WEB_EV_SIGNAL, 0, token, (uint32_t)signo, 0, NULL, 0);
    });
    [signal_sources addObject:s];
    dispatch_resume(s);
    return 0;
}

// ------------------------------------------------------------------ the tty

static struct termios saved_termios;
static int saved_fd = -1;
// The app was told to end while the terminal took nothing: nothing waits for the terminal any more.
static bool write_given_up;
static int quit_signal;
static char crash_bytes[512];
static size_t crash_len;
static int crash_fd = -1;
static char owned_names[PLAT_OWNED_SLOTS][PATH_MAX];
static int owned_shm[PLAT_OWNED_SLOTS];

int32_t plat_tty_open(void) {
    int fd = open("/dev/tty", O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);
    return fd < 0 ? -errno : fd;
}

int32_t plat_isatty(int32_t fd) { return isatty(fd); }

int32_t plat_tty_raw(int32_t fd) {
    struct termios t;
    if (tcgetattr(fd, &t) != 0) return -errno;
    saved_termios = t;
    saved_fd = fd;
    cfmakeraw(&t);
    t.c_cc[VMIN] = 1;
    t.c_cc[VTIME] = 0;
    if (tcsetattr(fd, TCSANOW, &t) != 0) return -errno;
    return 0;
}

void plat_tty_restore(int32_t fd) {
    if (saved_fd >= 0) tcsetattr(fd, write_given_up ? TCSANOW : TCSADRAIN, &saved_termios);
    // The terminal ends with the process that leads its session, and macOS lets that process end only once all output
    // is read: with a terminal that reads nothing, never, not even by SIGKILL. Any other process leaves the output to
    // the shell's terminal.
    if (write_given_up && getsid(0) == getpid()) tcflush(fd, TCOFLUSH);
}

int32_t plat_tty_size(int32_t fd, PlatWinsize *out) {
    struct winsize ws;
    if (ioctl(fd, TIOCGWINSZ, &ws) != 0) return -errno;
    out->cols = ws.ws_col;
    out->rows = ws.ws_row;
    out->px_w = ws.ws_xpixel;
    out->px_h = ws.ws_ypixel;
    return 0;
}

void plat_crash_owned(uint32_t slot, uint32_t shm, const uint8_t *name, size_t len) {
    if (slot >= PLAT_OWNED_SLOTS) return;
    owned_names[slot][0] = 0;
    owned_shm[slot] = shm != 0;
    if (len > 0) cpath(owned_names[slot], sizeof owned_names[slot], name, len);
}

static void on_crash(int sig) {
    for (int i = 0; i < PLAT_OWNED_SLOTS; i++) {
        if (!owned_names[i][0]) continue;
        if (owned_shm[i]) shm_unlink(owned_names[i]);
        else unlink(owned_names[i]);
    }
    if (crash_fd >= 0) {
        ssize_t w = write(crash_fd, crash_bytes, crash_len);
        (void)w;
        if (saved_fd >= 0) tcsetattr(saved_fd, TCSANOW, &saved_termios);
    }
    signal(sig, SIG_DFL);
    raise(sig);
}

void plat_crash_reset(int32_t fd, const uint8_t *reset, size_t len) {
    if (len > sizeof crash_bytes) len = sizeof crash_bytes;
    memcpy(crash_bytes, reset, len);
    crash_len = len;
    crash_fd = fd;
    int sigs[] = {SIGSEGV, SIGBUS, SIGABRT, SIGILL, SIGFPE, SIGTRAP};
    for (size_t i = 0; i < sizeof sigs / sizeof sigs[0]; i++) {
        struct sigaction sa;
        memset(&sa, 0, sizeof sa);
        sa.sa_handler = on_crash;
        sa.sa_flags = SA_RESETHAND;
        sigaction(sigs[i], &sa, NULL);
    }
}

// ------------------------------------------------------------------ fds

int64_t plat_read(int32_t fd, uint8_t *buf, size_t cap) {
    for (;;) {
        ssize_t r = read(fd, buf, cap);
        if (r >= 0) return r;
        if (errno == EINTR) continue;
        return -errno;
    }
}

int64_t plat_write(int32_t fd, const uint8_t *buf, size_t len) {
    for (;;) {
        ssize_t r = write(fd, buf, len);
        if (r >= 0) return r;
        if (errno == EINTR) continue;
        return -errno;
    }
}

// How long a write still waits for the terminal once a signal asked the app to end.
#define QUIT_GRACE_MS 500

static int64_t mono_ms(void) { return (int64_t)(clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000000); }

// Waits until a write to `fd` can go on; false when it should be given up. A terminal that takes nothing for a while is
// slow, not gone: one that is gone fails the write. Only a parent that is gone, or a signal to end, stops the wait.
// This is select() because macOS's poll() answers POLLNVAL at once for /dev/tty, and a loop around it would spin.
static bool wait_writable(int32_t fd) {
    int64_t give_up_at = 0;
    while (!write_given_up) {
        if (fd >= FD_SETSIZE || quit_queue >= FD_SETSIZE) return false;
        fd_set room, quit;
        FD_ZERO(&room);
        FD_SET(fd, &room);
        FD_ZERO(&quit);
        int64_t ms = 1000;
        if (give_up_at) ms = MAX(give_up_at - mono_ms(), 0);
        else if (quit_queue >= 0) FD_SET(quit_queue, &quit);
        struct timeval tv = {.tv_sec = ms / 1000, .tv_usec = (int)(ms % 1000 * 1000)};
        int n = select(MAX(fd, quit_queue) + 1, &quit, &room, NULL, &tv);
        if (n < 0 && errno != EINTR) return false;
        if (n > 0 && FD_ISSET(fd, &room)) return true;
        if (n > 0) {
            struct kevent came;
            struct timespec now = {0};
            if (kevent(quit_queue, NULL, 0, &came, 1, &now) == 1) quit_signal = (int)came.ident;
            give_up_at = mono_ms() + QUIT_GRACE_MS;
        }
        else if (n == 0 && (give_up_at || getppid() == 1)) write_given_up = true;
    }
    return false;
}

int32_t plat_write_all(int32_t fd, const uint8_t *buf, size_t len) {
    size_t at = 0;
    while (at < len) {
        ssize_t r = write(fd, buf + at, len - at);
        if (r > 0) {
            at += (size_t)r;
            continue;
        }
        if (r < 0 && errno == EINTR) continue;
        if (r < 0 && errno == EAGAIN) {
            if (!wait_writable(fd)) return -EAGAIN;
            continue;
        }
        return r < 0 ? -errno : -EIO;
    }
    return 0;
}

int32_t plat_write_ended_by(void) { return write_given_up ? quit_signal : 0; }

void plat_tty_drop_output(int32_t fd) { tcflush(fd, TCOFLUSH); }

void plat_close(int32_t fd) { close(fd); }

// ------------------------------------------------------------------ files

static double ms_of(struct timespec t) { return (double)t.tv_sec * 1000.0 + (double)t.tv_nsec / 1e6; }

int32_t plat_stat(const uint8_t *path, size_t len, uint32_t follow, PlatStat *out) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    struct stat st;
    if ((follow ? stat(p, &st) : lstat(p, &st)) != 0) return -errno;
    out->dev = (uint64_t)st.st_dev;
    out->ino = (uint64_t)st.st_ino;
    out->mode = st.st_mode;
    out->nlink = st.st_nlink;
    out->uid = st.st_uid;
    out->gid = st.st_gid;
    out->size = (uint64_t)st.st_size;
    out->mtime_ms = ms_of(st.st_mtimespec);
    out->ctime_ms = ms_of(st.st_ctimespec);
    out->birthtime_ms = ms_of(st.st_birthtimespec);
    return 0;
}

int64_t plat_realpath(const uint8_t *path, size_t len, uint8_t *out, size_t cap) {
    char p[PATH_MAX], r[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    if (!realpath(p, r)) return -errno;
    size_t n = strlen(r);
    if (n > cap) return -ERANGE;
    memcpy(out, r, n);
    return (int64_t)n;
}

int64_t plat_readdir(const uint8_t *path, size_t len, uint8_t *out, size_t cap) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    DIR *d = opendir(p);
    if (!d) return -errno;
    size_t at = 0;
    int too_small = 0;
    struct dirent *e;
    while ((e = readdir(d))) {
        if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
        size_t n = strlen(e->d_name);
        if (at + n + 1 > cap) {
            too_small = 1;
            at += n + 1;
            continue;
        }
        memcpy(out + at, e->d_name, n);
        out[at + n] = 0;
        at += n + 1;
    }
    closedir(d);
    return too_small ? -ERANGE : (int64_t)at;
}

int32_t plat_mkdir_all(const uint8_t *path, size_t len, uint32_t mode) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    for (char *s = p + 1; *s; s++) {
        if (*s != '/') continue;
        *s = 0;
        if (mkdir(p, (mode_t)mode) != 0 && errno != EEXIST) {
            int e = errno;
            *s = '/';
            return -e;
        }
        *s = '/';
    }
    if (mkdir(p, (mode_t)mode) != 0) {
        int e = errno;
        struct stat st;
        if (e == EEXIST && stat(p, &st) == 0 && S_ISDIR(st.st_mode)) return 0;
        return -e;
    }
    return 0;
}

int32_t plat_unlink(const uint8_t *path, size_t len) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    return unlink(p) == 0 ? 0 : -errno;
}

// ------------------------------------------------------------------ Unix sockets

int32_t plat_unix_listen(const uint8_t *path, size_t len) {
    struct sockaddr_un a;
    memset(&a, 0, sizeof a);
    a.sun_family = AF_UNIX;
    if (len >= sizeof a.sun_path) return -ENAMETOOLONG;
    memcpy(a.sun_path, path, len);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -errno;
    fcntl(fd, F_SETFD, FD_CLOEXEC);
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    if (bind(fd, (struct sockaddr *)&a, sizeof a) != 0 || listen(fd, 64) != 0) {
        int e = errno;
        close(fd);
        return -e;
    }
    return fd;
}

int32_t plat_unix_connect(const uint8_t *path, size_t len) {
    struct sockaddr_un a;
    memset(&a, 0, sizeof a);
    a.sun_family = AF_UNIX;
    if (len >= sizeof a.sun_path) return -ENAMETOOLONG;
    memcpy(a.sun_path, path, len);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -errno;
    fcntl(fd, F_SETFD, FD_CLOEXEC);
    if (connect(fd, (struct sockaddr *)&a, sizeof a) != 0) {
        int e = errno;
        close(fd);
        return -e;
    }
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
    return fd;
}

int32_t plat_unix_accept(int32_t fd) {
    int c = accept(fd, NULL, NULL);
    if (c < 0) return -errno;
    fcntl(c, F_SETFD, FD_CLOEXEC);
    fcntl(c, F_SETFL, fcntl(c, F_GETFL) | O_NONBLOCK);
    int one = 1;
    setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
    return c;
}

// ------------------------------------------------------------------ processes

int32_t plat_pid(void) { return getpid(); }
int32_t plat_ppid(void) { return getppid(); }
int32_t plat_alive(int32_t pid) { return pid > 0 && (kill(pid, 0) == 0 || errno == EPERM); }

// ------------------------------------------------------------------ opening panes

int32_t plat_access(const uint8_t *path, size_t len, int32_t mode) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    return access(p, mode) == 0 ? 0 : -errno;
}

int64_t plat_mkdtemp(const uint8_t *prefix, size_t len, uint8_t *out, size_t cap) {
    char p[PATH_MAX];
    if (len + 7 > sizeof p || memchr(prefix, 0, len)) return -ENAMETOOLONG;
    memcpy(p, prefix, len);
    memcpy(p + len, "XXXXXX", 7);
    if (!mkdtemp(p)) return -errno;
    size_t n = strlen(p);
    if (n > cap) return -ERANGE;
    memcpy(out, p, n);
    return (int64_t)n;
}

int32_t plat_rmdir(const uint8_t *path, size_t len) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    return rmdir(p) == 0 ? 0 : -errno;
}

int32_t plat_write_path(const uint8_t *path, size_t len, const uint8_t *data, size_t data_len) {
    char p[PATH_MAX];
    if (!cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
    int fd = open(p, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
    if (fd < 0) return -errno;
    size_t at = 0;
    while (at < data_len) {
        ssize_t w = write(fd, data + at, data_len - at);
        if (w < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            close(fd);
            return -e;
        }
        at += (size_t)w;
    }
    close(fd);
    return 0;
}

int64_t plat_hostname(uint8_t *out, size_t cap) {
    char name[256];
    if (gethostname(name, sizeof name) != 0) return -errno;
    name[sizeof name - 1] = 0;
    size_t n = strlen(name);
    if (n > cap) n = cap;
    memcpy(out, name, n);
    return (int64_t)n;
}

void plat_sleep_ms(uint32_t ms) {
    struct timespec ts = {ms / 1000, (long)(ms % 1000) * 1000000L};
    while (nanosleep(&ts, &ts) != 0 && errno == EINTR) {}
}

int64_t plat_tty_ask(int32_t in_fd, int32_t out_fd, const uint8_t *query, size_t len, uint8_t end, uint8_t *out,
                     size_t cap, uint32_t timeout_ms) {
    struct termios before, raw;
    if (tcgetattr(in_fd, &before) != 0) return -errno;
    raw = before;
    cfmakeraw(&raw);
    if (tcsetattr(in_fd, TCSANOW, &raw) != 0) return -errno;
    size_t got = 0;
    size_t at = 0;
    while (at < len) {
        ssize_t w = write(out_fd, query + at, len - at);
        if (w < 0) {
            if (errno == EINTR) continue;
            break;
        }
        at += (size_t)w;
    }
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    while (at == len && got < cap) {
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        long spent = (now.tv_sec - start.tv_sec) * 1000 + (now.tv_nsec - start.tv_nsec) / 1000000;
        if (spent >= (long)timeout_ms) break;
        struct pollfd pfd = {in_fd, POLLIN, 0};
        int r = poll(&pfd, 1, (int)(timeout_ms - spent));
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) break;
        ssize_t n = read(in_fd, out + got, cap - got);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        got += (size_t)n;
        if (out[got - 1] == end) break;
    }
    tcsetattr(in_fd, TCSANOW, &before);
    return (int64_t)got;
}
