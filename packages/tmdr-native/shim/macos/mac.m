// plat.h on macOS: what posix.c does not do.
#import <AppKit/AppKit.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/sysctl.h>
#include <unistd.h>

#include "posix.h"
#include "web.h"

static NSString *str_of(const uint8_t *p, size_t n) {
    if (!n) return @"";
    return [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding] ?: @"";
}

int32_t plat_failed(int error) { return -error; }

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
double plat_display_scale(uint32_t rows, uint32_t px_h) {
    (void)rows;
    (void)px_h;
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

// ------------------------------------------------------------------ watches

static NSMutableDictionary<NSNumber *, dispatch_source_t> *path_watches;

int32_t plat_watch_path(const uint8_t *path, size_t len, uint32_t token) {
    char p[PATH_MAX];
    if (!plat_cpath(p, sizeof p, path, len)) return -ENAMETOOLONG;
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

// ------------------------------------------------------------------ writes that wait

// The app was told to end while the terminal took nothing: nothing waits for the terminal any more.
static bool write_given_up;
static int quit_signal;

// How long a write still waits for the terminal once a signal asked the app to end.
#define QUIT_GRACE_MS 500

static int64_t mono_ms(void) { return (int64_t)(clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000000); }

// Waits until a write to `fd` can go on; false when it should be given up. A terminal that takes nothing for a while is
// slow, not gone: one that is gone fails the write. Only a parent that is gone, or a signal to end, stops the wait.
// This is select() because macOS's poll() answers POLLNVAL at once for /dev/tty, and a loop around it would spin.
bool plat_wait_writable(int32_t fd) {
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

bool plat_gave_up_writing(void) { return write_given_up; }

int32_t plat_write_ended_by(void) { return write_given_up ? quit_signal : 0; }
