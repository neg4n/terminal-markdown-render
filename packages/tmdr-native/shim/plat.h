// The rest of the operating system for tmdr: the tty, files, sockets, the clipboard, watches, signals and the
// crash reset. Calls that can fail answer 0 or a count, or -errno
// with macOS's numbers, which sys/plat.rs in tmdr-core names.
#ifndef TMDR_PLAT_H
#define TMDR_PLAT_H

#include <stddef.h>
#include <stdint.h>

typedef struct {
    uint64_t dev, ino;
    uint32_t mode, nlink, uid, gid;
    uint64_t size;
    double mtime_ms, ctime_ms, birthtime_ms;
} PlatStat;

typedef struct {
    uint32_t cols, rows, px_w, px_h;
} PlatWinsize;

// ---- desktop
int32_t plat_clipboard_write(const uint8_t *text, size_t len);
int32_t plat_open_url(const uint8_t *url, size_t len);
int32_t plat_reveal(const uint8_t *path, size_t len);
double plat_display_scale(uint32_t rows, uint32_t px_h);  // of the display under a terminal of this size
int32_t plat_shm_put(const uint8_t *name, size_t name_len, const uint8_t *data, size_t len);
// Removes a POSIX shared memory object that a terminal did not take.
int32_t plat_shm_unlink(const uint8_t *name, size_t name_len);
int32_t plat_temp_put(const uint8_t *data, size_t len, uint8_t *path_out, size_t cap);

// ---- watches (events through web.h's queue)
int32_t plat_watch_path(const uint8_t *path, size_t len, uint32_t token);
void plat_unwatch_path(uint32_t token);
int32_t plat_watch_signal(int32_t signo, uint32_t token);

// ---- the tty
int32_t plat_tty_open(void);                      // /dev/tty, non-blocking
int32_t plat_tty_raw(int32_t fd);                 // saves termios, then raw
void plat_tty_restore(int32_t fd);                // the saved termios
int32_t plat_tty_size(int32_t fd, PlatWinsize *out);
int32_t plat_isatty(int32_t fd);
void plat_crash_reset(int32_t fd, const uint8_t *reset, size_t len);
// What the terminal shows below its own screen if the process crashes from here on.
void plat_crash_note(const char *text);
// A shared memory object (shm 1) or file (shm 0) made for the terminal that the crash handler removes, in one of
// PLAT_OWNED_SLOTS slots; an empty name empties the slot.
#define PLAT_OWNED_SLOTS 6
void plat_crash_owned(uint32_t slot, uint32_t shm, const uint8_t *name, size_t len);

// ---- fds
int64_t plat_read(int32_t fd, uint8_t *buf, size_t cap);   // 0 at the end, -EAGAIN when nothing is there
int64_t plat_write(int32_t fd, const uint8_t *buf, size_t len);  // what went out, -errno
int32_t plat_write_all(int32_t fd, const uint8_t *buf, size_t len);  // waits for room
int32_t plat_write_ended_by(void);  // the signal that made a write give up waiting, or 0
void plat_tty_drop_output(int32_t fd);  // what the terminal has not read
void plat_close(int32_t fd);

// ---- files
int32_t plat_stat(const uint8_t *path, size_t len, uint32_t follow, PlatStat *out);
int64_t plat_realpath(const uint8_t *path, size_t len, uint8_t *out, size_t cap);
int64_t plat_readdir(const uint8_t *path, size_t len, uint8_t *out, size_t cap);  // NUL after each name; -ERANGE: too small
int32_t plat_mkdir_all(const uint8_t *path, size_t len, uint32_t mode);
int32_t plat_unlink(const uint8_t *path, size_t len);

// ---- Unix sockets
int32_t plat_unix_listen(const uint8_t *path, size_t len);
int32_t plat_unix_accept(int32_t fd);
int32_t plat_unix_connect(const uint8_t *path, size_t len);

// ---- processes
int32_t plat_pid(void);
int32_t plat_ppid(void);
int32_t plat_alive(int32_t pid);

// ---- opening panes (split/ in tmdr-core): what pixel's terminal modules do with node:fs and node:os
int32_t plat_access(const uint8_t *path, size_t len, int32_t mode);  // 0 when access(2) allows it
int64_t plat_mkdtemp(const uint8_t *prefix, size_t len, uint8_t *out, size_t cap);  // prefix + XXXXXX; the path's length
int32_t plat_rmdir(const uint8_t *path, size_t len);
int32_t plat_write_path(const uint8_t *path, size_t len, const uint8_t *data, size_t data_len);  // O_CREAT|O_TRUNC
int64_t plat_hostname(uint8_t *out, size_t cap);
void plat_sleep_ms(uint32_t ms);
// Raw mode on in_fd, writes query to out_fd, reads replies until one ends in `end` or timeout_ms passes, restores the
// mode. Answers the bytes read, or -errno.
int64_t plat_tty_ask(int32_t in_fd, int32_t out_fd, const uint8_t *query, size_t len, uint8_t end, uint8_t *out,
                     size_t cap, uint32_t timeout_ms);

// ---- frames (frame.c)
int32_t plat_log_open(const uint8_t *path, size_t len);  // O_APPEND, truncated first; the fd or -1
double plat_cpu_ms(void);  // this thread's CPU time
// The hash of each of `rows` rows from row `from` of a `w`-pixel-wide RGBA image into out[0 .. rows); 0 past `len`.
void plat_row_hashes(const uint8_t *rgba, size_t len, uint32_t w, uint32_t from, uint64_t *out, size_t rows);
void plat_row_hashes_split(const uint8_t *rgba, size_t len, uint32_t w, uint32_t from, uint32_t x0, uint32_t x1,
                           uint64_t *out, size_t rows, uint64_t *masked, size_t masked_rows);

#endif
