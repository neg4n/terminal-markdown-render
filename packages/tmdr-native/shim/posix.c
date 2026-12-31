// plat.h where macOS and Linux agree: shared memory, the tty, fds, files, sockets and panes. The rest is in
// macos/mac.m and linux/linux.c.
#ifdef __linux__
#define _GNU_SOURCE
#endif
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#include "posix.h"

// A NUL-terminated copy of (p, n) in buf, or NULL when it does not fit or holds a NUL.
const char *plat_cpath(char *buf, size_t cap, const uint8_t *p, size_t n) {
    if (n >= cap || memchr(p, 0, n)) return NULL;
    memcpy(buf, p, n);
    buf[n] = 0;
    return buf;
}

// ------------------------------------------------------------------ shared memory and temporary files

int32_t plat_shm_put(const uint8_t *name, size_t name_len, const uint8_t *data, size_t len) {
    char n[64];
    if (!plat_cpath(n, sizeof n, name, name_len)) return plat_failed(ENAMETOOLONG);
    shm_unlink(n);
    int fd = shm_open(n, O_CREAT | O_EXCL | O_RDWR, 0600);
    if (fd < 0) return plat_failed(errno);
    int e = ftruncate(fd, (off_t)len) == 0 ? 0 : errno;
#ifdef __linux__
    // ftruncate sets the size without taking the room, and writing where there is none is a SIGBUS.
    if (e == 0) e = posix_fallocate(fd, 0, (off_t)len);
#endif
    if (e != 0) {
        close(fd);
        shm_unlink(n);
        return plat_failed(e);
    }
    void *m = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (m == MAP_FAILED) {
        shm_unlink(n);
        return plat_failed(errno);
    }
    memcpy(m, data, len);
    munmap(m, len);
    return 0;
}

int32_t plat_shm_unlink(const uint8_t *name, size_t name_len) {
    char n[64];
    if (!plat_cpath(n, sizeof n, name, name_len)) return plat_failed(ENAMETOOLONG);
    return shm_unlink(n) == 0 ? 0 : plat_failed(errno);
}

// Writes data to a fresh file whose name contains tty-graphics-protocol (the terminal deletes it) and returns the
// path's length.
int32_t plat_temp_put(const uint8_t *data, size_t len, uint8_t *path_out, size_t cap) {
    const char *dir = getenv("TMPDIR");
    char tmpl[PATH_MAX];
    snprintf(tmpl, sizeof tmpl, "%s/tmdr-tty-graphics-protocol-XXXXXX", dir && *dir ? dir : "/tmp");
    int fd = mkstemp(tmpl);
    if (fd < 0) return plat_failed(errno);
    size_t at = 0;
    while (at < len) {
        ssize_t w = write(fd, data + at, len - at);
        if (w < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            close(fd);
            unlink(tmpl);
            return plat_failed(e);
        }
        at += (size_t)w;
    }
    close(fd);
    size_t n = strlen(tmpl);
    if (n > cap) {
        unlink(tmpl);
        return plat_failed(ENAMETOOLONG);
    }
    memcpy(path_out, tmpl, n);
    return (int32_t)n;
}

// ------------------------------------------------------------------ the tty

static struct termios saved_termios;
static int saved_fd = -1;
static char crash_bytes[512];
static size_t crash_len;
static int crash_fd = -1;
static char owned_names[PLAT_OWNED_SLOTS][PATH_MAX];
static int owned_shm[PLAT_OWNED_SLOTS];

int32_t plat_tty_open(void) {
    int fd = open("/dev/tty", O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);
    return fd < 0 ? plat_failed(errno) : fd;
}

int32_t plat_isatty(int32_t fd) { return isatty(fd); }

// WebKit's processes on Linux write warnings to the stderr they start with, which on a terminal lands in the picture.
static int kept_stderr = -1;

static void hush_stderr(void) {
#ifdef __linux__
    if (kept_stderr >= 0 || !isatty(STDERR_FILENO)) return;
    int null = open("/dev/null", O_WRONLY | O_CLOEXEC);
    if (null < 0) return;
    kept_stderr = fcntl(STDERR_FILENO, F_DUPFD_CLOEXEC, 3);
    if (kept_stderr >= 0) dup2(null, STDERR_FILENO);
    close(null);
#endif
}

static void restore_stderr(void) {
    if (kept_stderr < 0) return;
    dup2(kept_stderr, STDERR_FILENO);
    close(kept_stderr);
    kept_stderr = -1;
}

int32_t plat_tty_raw(int32_t fd) {
    struct termios t;
    if (tcgetattr(fd, &t) != 0) return plat_failed(errno);
    saved_termios = t;
    saved_fd = fd;
    cfmakeraw(&t);
    t.c_cc[VMIN] = 1;
    t.c_cc[VTIME] = 0;
    if (tcsetattr(fd, TCSANOW, &t) != 0) return plat_failed(errno);
    hush_stderr();
    return 0;
}

void plat_tty_restore(int32_t fd) {
    restore_stderr();
    if (saved_fd >= 0) tcsetattr(fd, plat_gave_up_writing() ? TCSANOW : TCSADRAIN, &saved_termios);
    // The terminal ends with the process that leads its session, and macOS lets that process end only once all output
    // is read: with a terminal that reads nothing, never, not even by SIGKILL. Any other process leaves the output to
    // the shell's terminal.
    if (plat_gave_up_writing() && getsid(0) == getpid()) tcflush(fd, TCOFLUSH);
}

int32_t plat_tty_size(int32_t fd, PlatWinsize *out) {
    struct winsize ws;
    if (ioctl(fd, TIOCGWINSZ, &ws) != 0) return plat_failed(errno);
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
    if (len > 0) plat_cpath(owned_names[slot], sizeof owned_names[slot], name, len);
}

static char crash_note[512];

// Every line starts at the left edge, also where no tty turns a line feed into that.
static size_t add_note(size_t at, const char *text) {
    for (; *text && at + 2 < sizeof crash_note; text++) {
        if (*text == '\n') crash_note[at++] = '\r';
        crash_note[at++] = *text;
    }
    crash_note[at] = 0;
    return at;
}

void plat_crash_note(const char *text) {
    size_t at = add_note(add_note(0, "terminal-markdown-render: "), text);
    // Cut to leave room for the line's end.
    if (at > sizeof crash_note - 3) at = sizeof crash_note - 3;
    add_note(at, "\n");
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
        w = write(crash_fd, crash_note, strlen(crash_note));
        (void)w;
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
        // The stack it runs on may be the one that overflowed; Rust gives every thread another one for this.
        sa.sa_flags = SA_RESETHAND | SA_ONSTACK;
        sigaction(sigs[i], &sa, NULL);
    }
}

// ------------------------------------------------------------------ fds

int64_t plat_read(int32_t fd, uint8_t *buf, size_t cap) {
    for (;;) {
        ssize_t r = read(fd, buf, cap);
        if (r >= 0) return r;
        if (errno == EINTR) continue;
        return plat_failed(errno);
    }
}

int64_t plat_write(int32_t fd, const uint8_t *buf, size_t len) {
    for (;;) {
        ssize_t r = write(fd, buf, len);
        if (r >= 0) return r;
        if (errno == EINTR) continue;
        return plat_failed(errno);
    }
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
            if (!plat_wait_writable(fd)) return plat_failed(EAGAIN);
            continue;
        }
        return r < 0 ? plat_failed(errno) : plat_failed(EIO);
    }
    return 0;
}

void plat_tty_drop_output(int32_t fd) { tcflush(fd, TCOFLUSH); }

void plat_close(int32_t fd) { close(fd); }

// ------------------------------------------------------------------ files

static double ms_of(struct timespec t) { return (double)t.tv_sec * 1000.0 + (double)t.tv_nsec / 1e6; }

int32_t plat_stat(const uint8_t *path, size_t len, uint32_t follow, PlatStat *out) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    struct stat st;
    if ((follow ? stat(p, &st) : lstat(p, &st)) != 0) return plat_failed(errno);
    out->dev = (uint64_t)st.st_dev;
    out->ino = (uint64_t)st.st_ino;
    out->mode = st.st_mode;
    out->nlink = st.st_nlink;
    out->uid = st.st_uid;
    out->gid = st.st_gid;
    out->size = (uint64_t)st.st_size;
#ifdef __APPLE__
    out->mtime_ms = ms_of(st.st_mtimespec);
    out->ctime_ms = ms_of(st.st_ctimespec);
    out->birthtime_ms = ms_of(st.st_birthtimespec);
#else
    out->mtime_ms = ms_of(st.st_mtim);
    out->ctime_ms = ms_of(st.st_ctim);
    // stat(2) has no birth time on Linux; Node answers the change time where the file system has none.
    struct statx sx;
    bool born = statx(AT_FDCWD, p, follow ? 0 : AT_SYMLINK_NOFOLLOW, STATX_BTIME, &sx) == 0 && (sx.stx_mask & STATX_BTIME);
    out->birthtime_ms = born ? (double)sx.stx_btime.tv_sec * 1000.0 + sx.stx_btime.tv_nsec / 1e6 : out->ctime_ms;
#endif
    return 0;
}

int64_t plat_realpath(const uint8_t *path, size_t len, uint8_t *out, size_t cap) {
    char p[PATH_MAX], r[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    if (!realpath(p, r)) return plat_failed(errno);
    size_t n = strlen(r);
    if (n > cap) return plat_failed(ERANGE);
    memcpy(out, r, n);
    return (int64_t)n;
}

int64_t plat_readdir(const uint8_t *path, size_t len, uint8_t *out, size_t cap) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    DIR *d = opendir(p);
    if (!d) return plat_failed(errno);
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
    return too_small ? plat_failed(ERANGE) : (int64_t)at;
}

int32_t plat_mkdir_all(const uint8_t *path, size_t len, uint32_t mode) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    for (char *s = p + 1; *s; s++) {
        if (*s != '/') continue;
        *s = 0;
        if (mkdir(p, (mode_t)mode) != 0 && errno != EEXIST) {
            int e = errno;
            *s = '/';
            return plat_failed(e);
        }
        *s = '/';
    }
    if (mkdir(p, (mode_t)mode) != 0) {
        int e = errno;
        struct stat st;
        if (e == EEXIST && stat(p, &st) == 0 && S_ISDIR(st.st_mode)) return 0;
        return plat_failed(e);
    }
    return 0;
}

int32_t plat_unlink(const uint8_t *path, size_t len) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    return unlink(p) == 0 ? 0 : plat_failed(errno);
}

// ------------------------------------------------------------------ Unix sockets

// A client that is gone fails the write instead of ending the app.
static void no_sigpipe(int fd) {
#ifdef SO_NOSIGPIPE
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#else
    (void)fd;
    signal(SIGPIPE, SIG_IGN);
#endif
}

int32_t plat_unix_listen(const uint8_t *path, size_t len) {
    struct sockaddr_un a;
    memset(&a, 0, sizeof a);
    a.sun_family = AF_UNIX;
    if (len >= sizeof a.sun_path) return plat_failed(ENAMETOOLONG);
    memcpy(a.sun_path, path, len);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return plat_failed(errno);
    fcntl(fd, F_SETFD, FD_CLOEXEC);
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    if (bind(fd, (struct sockaddr *)&a, sizeof a) != 0 || listen(fd, 64) != 0) {
        int e = errno;
        close(fd);
        return plat_failed(e);
    }
    return fd;
}

int32_t plat_unix_connect(const uint8_t *path, size_t len) {
    struct sockaddr_un a;
    memset(&a, 0, sizeof a);
    a.sun_family = AF_UNIX;
    if (len >= sizeof a.sun_path) return plat_failed(ENAMETOOLONG);
    memcpy(a.sun_path, path, len);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return plat_failed(errno);
    fcntl(fd, F_SETFD, FD_CLOEXEC);
    if (connect(fd, (struct sockaddr *)&a, sizeof a) != 0) {
        int e = errno;
        close(fd);
        return plat_failed(e);
    }
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    no_sigpipe(fd);
    return fd;
}

int32_t plat_unix_accept(int32_t fd) {
    int c = accept(fd, NULL, NULL);
    if (c < 0) return plat_failed(errno);
    fcntl(c, F_SETFD, FD_CLOEXEC);
    fcntl(c, F_SETFL, fcntl(c, F_GETFL) | O_NONBLOCK);
    no_sigpipe(c);
    return c;
}

// ------------------------------------------------------------------ processes

int32_t plat_pid(void) { return getpid(); }
int32_t plat_ppid(void) { return getppid(); }
int32_t plat_alive(int32_t pid) { return pid > 0 && (kill(pid, 0) == 0 || errno == EPERM); }

// ------------------------------------------------------------------ opening panes

int32_t plat_access(const uint8_t *path, size_t len, int32_t mode) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    return access(p, mode) == 0 ? 0 : plat_failed(errno);
}

int64_t plat_mkdtemp(const uint8_t *prefix, size_t len, uint8_t *out, size_t cap) {
    char p[PATH_MAX];
    if (len + 7 > sizeof p || memchr(prefix, 0, len)) return plat_failed(ENAMETOOLONG);
    memcpy(p, prefix, len);
    memcpy(p + len, "XXXXXX", 7);
    if (!mkdtemp(p)) return plat_failed(errno);
    size_t n = strlen(p);
    if (n > cap) return plat_failed(ERANGE);
    memcpy(out, p, n);
    return (int64_t)n;
}

int32_t plat_rmdir(const uint8_t *path, size_t len) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    return rmdir(p) == 0 ? 0 : plat_failed(errno);
}

int32_t plat_write_path(const uint8_t *path, size_t len, const uint8_t *data, size_t data_len) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return plat_failed(ENAMETOOLONG);
    int fd = open(p, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
    if (fd < 0) return plat_failed(errno);
    size_t at = 0;
    while (at < data_len) {
        ssize_t w = write(fd, data + at, data_len - at);
        if (w < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            close(fd);
            return plat_failed(e);
        }
        at += (size_t)w;
    }
    close(fd);
    return 0;
}

int64_t plat_hostname(uint8_t *out, size_t cap) {
    char name[256];
    if (gethostname(name, sizeof name) != 0) return plat_failed(errno);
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
    if (tcgetattr(in_fd, &before) != 0) return plat_failed(errno);
    raw = before;
    cfmakeraw(&raw);
    if (tcsetattr(in_fd, TCSANOW, &raw) != 0) return plat_failed(errno);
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
