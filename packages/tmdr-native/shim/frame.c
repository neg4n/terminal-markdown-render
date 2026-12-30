// Pixel and timing helpers for the presenter (present.blood, bands.blood): row hashes, the frame log and CPU time.
// Plain C on bytes, so Blood never loops over pixels.
#ifdef __linux__
#define _GNU_SOURCE
#endif
#include <string.h>

#include "plat.h"

// windows/plat.cpp has its own of these two.
#ifndef _WIN32
#include <fcntl.h>
#include <limits.h>
#include <time.h>
#include <unistd.h>

int32_t plat_log_open(const uint8_t *path, size_t len) {
    char p[PATH_MAX];
    if (len == 0 || len >= sizeof p) return -1;
    memcpy(p, path, len);
    p[len] = 0;
    return open(p, O_WRONLY | O_CREAT | O_TRUNC | O_APPEND | O_CLOEXEC, 0644);
}

double plat_cpu_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}
#endif

// A 64-bit hash of each row: four independent lanes of multiply-xor over 8-byte words, so the multiplies overlap.
// Equal rows give equal hashes; different rows collide with probability about 2^-64.
static inline uint64_t mix(uint64_t h, uint64_t w) {
    h ^= w;
    h *= 0x9E3779B97F4A7C15ull;
    return h ^ (h >> 29);
}

static uint64_t row_hash(const uint8_t *row, size_t bytes) {
    uint64_t a = 0x243F6A8885A308D3ull, b = 0x13198A2E03707344ull, c = 0xA4093822299F31D0ull, d = 0x082EFA98EC4E6C89ull;
    size_t i = 0;
    for (; i + 32 <= bytes; i += 32) {
        uint64_t w0, w1, w2, w3;
        memcpy(&w0, row + i, 8);
        memcpy(&w1, row + i + 8, 8);
        memcpy(&w2, row + i + 16, 8);
        memcpy(&w3, row + i + 24, 8);
        a = mix(a, w0);
        b = mix(b, w1);
        c = mix(c, w2);
        d = mix(d, w3);
    }
    for (; i + 8 <= bytes; i += 8) {
        uint64_t w;
        memcpy(&w, row + i, 8);
        a = mix(a, w);
    }
    for (; i < bytes; i++) b = mix(b, row[i]);
    uint64_t h = mix(mix(mix(a, b), c), d);
    h = mix(h, bytes);
    return h ? h : 1;
}

void plat_row_hashes(const uint8_t *rgba, size_t len, uint32_t w, uint32_t from, uint64_t *out, size_t rows) {
    size_t stride = (size_t)w * 4;
    for (size_t r = 0; r < rows; r++) {
        size_t at = ((size_t)from + r) * stride;
        out[r] = at + stride <= len ? row_hash(rgba + at, stride) : 0;
    }
}

// Row hashes with columns [x0, x1) apart: `out` gets each whole row's, `masked` each row's without those columns (the
// pixels a pinned overlay covers). Both are of the parts' hashes, so one pass gives them.
void plat_row_hashes_split(const uint8_t *rgba, size_t len, uint32_t w, uint32_t from, uint32_t x0, uint32_t x1,
                           uint64_t *out, size_t rows, uint64_t *masked, size_t masked_rows) {
    size_t stride = (size_t)w * 4;
    if (x1 > w) x1 = w;
    if (x0 > x1) x0 = x1;
    size_t a = (size_t)x0 * 4, b = (size_t)x1 * 4;
    if (masked_rows < rows) rows = masked_rows;
    for (size_t r = 0; r < rows; r++) {
        size_t at = ((size_t)from + r) * stride;
        if (at + stride > len) {
            out[r] = 0;
            masked[r] = 0;
            continue;
        }
        const uint8_t *row = rgba + at;
        uint64_t left = row_hash(row, a), mid = row_hash(row + a, b - a), right = row_hash(row + b, stride - b);
        uint64_t m = mix(mix(left, 0x5555555555555555ull), right);
        uint64_t f = mix(mix(left, mid), right);
        masked[r] = m ? m : 1;
        out[r] = f ? f : 1;
    }
}
