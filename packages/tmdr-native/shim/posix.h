// What posix.c and the system's own file (macos/mac.m, linux/linux.c) need of each other.
#ifndef TMDR_POSIX_H
#define TMDR_POSIX_H

#include <stdbool.h>

#include "plat.h"

// A NUL-terminated copy of (p, n) in buf, or NULL when it does not fit or holds a NUL.
const char *plat_cpath(char *buf, size_t cap, const uint8_t *p, size_t n);

// What a call that failed with `error` answers: minus its number on macOS, on every system.
int32_t plat_failed(int error);

// Waits until a write to `fd` can go on; false when it should be given up.
bool plat_wait_writable(int32_t fd);
bool plat_gave_up_writing(void);

// What the terminal shows below its own screen if the process crashes from here on.
void plat_crash_note(const char *text);

#endif
