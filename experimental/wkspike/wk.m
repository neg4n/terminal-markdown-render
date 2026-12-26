// Throwaway prototype: an offscreen WKWebView driven from Blood. Not production code.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <mach/mach_time.h>
#include <poll.h>
#include <stdint.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <termios.h>
#include <unistd.h>

typedef struct {
    uint32_t cols, rows, xpix, ypix;
} WkWinsize;

typedef struct {
    uint32_t width, height; // pixels of the last frame
    double ms;              // time the call took
    double scale;           // backing scale of the window
} WkFrame;

static double now_ms(void) {
    static mach_timebase_info_data_t tb;
    if (tb.denom == 0) mach_timebase_info(&tb);
    return (double)mach_absolute_time() * tb.numer / tb.denom / 1e6;
}

@interface WkNav : NSObject <WKNavigationDelegate>
@property BOOL done;
@property BOOL failed;
@end
@implementation WkNav
- (void)webView:(WKWebView *)w didFinishNavigation:(WKNavigation *)n { self.done = YES; }
- (void)webView:(WKWebView *)w didFailNavigation:(WKNavigation *)n withError:(NSError *)e { self.failed = YES; self.done = YES; }
- (void)webView:(WKWebView *)w didFailProvisionalNavigation:(WKNavigation *)n withError:(NSError *)e { self.failed = YES; self.done = YES; }
@end

static NSWindow *window;
static WKWebView *view;
static WkNav *nav;

static BOOL spin_until(BOOL (^cond)(void), double timeout_ms) {
    double end = now_ms() + timeout_ms;
    while (!cond()) {
        if (now_ms() > end) return NO;
        [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.001]];
    }
    return YES;
}

int32_t wk_winsize(WkWinsize *out) {
    struct winsize ws;
    int fd = open("/dev/tty", O_RDONLY);
    if (fd < 0) return -1;
    int rc = ioctl(fd, TIOCGWINSZ, &ws);
    close(fd);
    if (rc != 0) return -1;
    out->cols = ws.ws_col; out->rows = ws.ws_row; out->xpix = ws.ws_xpixel; out->ypix = ws.ws_ypixel;
    return 0;
}

// placement: 0 = window far off screen, 1 = window never ordered in, 2 = on screen with alpha 0
int32_t wk_open(const uint8_t *path, size_t path_len, uint32_t width_pt, uint32_t height_pt, uint32_t placement, WkFrame *out) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSRect frame = NSMakeRect(0, 0, width_pt, height_pt);
        window = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        WKWebViewConfiguration *cfg = [WKWebViewConfiguration new];
        cfg.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        view = [[WKWebView alloc] initWithFrame:frame configuration:cfg];
        nav = [WkNav new];
        view.navigationDelegate = nav;
        window.contentView = view;
        if (placement == 0) {
            [window setFrameOrigin:NSMakePoint(-30000, -30000)];
            [window orderBack:nil];
        } else if (placement == 2) {
            window.alphaValue = 0.0;
            window.ignoresMouseEvents = YES;
            [window orderBack:nil];
        }
        NSString *p = [[NSString alloc] initWithBytes:path length:path_len encoding:NSUTF8StringEncoding];
        NSURL *url = [NSURL fileURLWithPath:p];
        double t0 = now_ms();
        [view loadFileURL:url allowingReadAccessToURL:[url URLByDeletingLastPathComponent]];
        BOOL ok = spin_until(^{ return nav.done; }, 15000);
        out->ms = now_ms() - t0;
        out->scale = window.backingScaleFactor;
        if (!ok) return -2;
        return nav.failed ? -3 : 0;
    }
}

// Copies the current viewport into rgba as straight RGBA8 (the page is opaque, so premultiplied equals straight).
int32_t wk_snapshot(uint8_t *rgba, size_t cap, WkFrame *out) {
    @autoreleasepool {
        __block NSImage *image = nil;
        __block BOOL done = NO;
        double t0 = now_ms();
        [view takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *img, NSError *err) {
            image = img;
            done = YES;
        }];
        if (!spin_until(^{ return done; }, 10000)) return -2;
        if (!image) return -3;
        CGImageRef cg = [image CGImageForProposedRect:NULL context:nil hints:nil];
        if (!cg) return -4;
        size_t w = CGImageGetWidth(cg), h = CGImageGetHeight(cg);
        if (w * h * 4 > cap) return -5;
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGContextRef ctx = CGBitmapContextCreate(rgba, w, h, 8, w * 4, cs, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        CGColorSpaceRelease(cs);
        if (!ctx) return -6;
        CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), cg);
        CGContextRelease(ctx);
        out->ms = now_ms() - t0;
        out->width = (uint32_t)w;
        out->height = (uint32_t)h;
        out->scale = window.backingScaleFactor;
        return 0;
    }
}

int32_t wk_scroll(int32_t dy_pt, WkFrame *out) {
    @autoreleasepool {
        __block BOOL done = NO;
        double t0 = now_ms();
        NSString *js = [NSString stringWithFormat:@"window.scrollBy(0, %d); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(window.scrollY))))", dy_pt];
        [view callAsyncJavaScript:[@"return " stringByAppendingString:js] arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id v, NSError *e) { done = YES; }];
        if (!spin_until(^{ return done; }, 10000)) return -2;
        out->ms = now_ms() - t0;
        return 0;
    }
}

int32_t wk_shm_put(const uint8_t *name, size_t name_len, const uint8_t *data, size_t len) {
    char n[64];
    if (name_len >= sizeof n) return -1;
    memcpy(n, name, name_len);
    n[name_len] = 0;
    shm_unlink(n);
    int fd = shm_open(n, O_CREAT | O_RDWR, 0600);
    if (fd < 0) return -2;
    if (ftruncate(fd, (off_t)len) != 0) { close(fd); return -3; }
    void *m = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (m == MAP_FAILED) return -4;
    memcpy(m, data, len);
    munmap(m, len);
    return 0;
}

static struct termios saved;
static int tty_fd = -1;

int32_t wk_tty_raw(void) {
    tty_fd = open("/dev/tty", O_RDWR);
    if (tty_fd < 0) return -1;
    tcgetattr(tty_fd, &saved);
    struct termios raw = saved;
    raw.c_lflag &= ~(ICANON | ECHO);
    raw.c_cc[VMIN] = 0;
    raw.c_cc[VTIME] = 0;
    return tcsetattr(tty_fd, TCSANOW, &raw);
}

void wk_tty_restore(void) {
    if (tty_fd >= 0) { tcsetattr(tty_fd, TCSANOW, &saved); close(tty_fd); tty_fd = -1; }
}

// Reads until a Kitty reply for image `id` (ESC _G i=<id>; ... ESC \) arrives or timeout_ms passes.
// Returns the byte count read, which may include replies for other images.
int64_t wk_tty_reply(uint8_t *out, size_t cap, uint32_t id, uint32_t timeout_ms) {
    size_t n = 0;
    char want[32];
    snprintf(want, sizeof want, "i=%u;", id);
    double end = now_ms() + timeout_ms;
    while (n + 1 < cap) {
        double left = end - now_ms();
        if (left <= 0) break;
        struct pollfd p = { .fd = tty_fd, .events = POLLIN };
        int pr = poll(&p, 1, (int)left);
        if (pr < 0) { if (errno == EINTR) continue; return -errno; }
        if (pr == 0) break;
        ssize_t r = read(tty_fd, out + n, cap - 1 - n);
        if (r < 0) { if (errno == EINTR || errno == EAGAIN) continue; return -errno; }
        if (r == 0) { usleep(1000); continue; }
        n += (size_t)r;
        out[n] = 0;
        char *hit = strstr((char *)out, want);
        if (hit && strstr(hit, "\x1b\\")) break;
    }
    return (int64_t)n;
}

double wk_now_ms(void) { return now_ms(); }
