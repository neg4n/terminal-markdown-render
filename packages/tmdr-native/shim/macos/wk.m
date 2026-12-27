// web.h on macOS: WKWebView views in windows that claim to be key and visible, driven from one run loop.
// Every delegate callback queues a WebEvent and stops the run loop; Blood drains the queue after web_wait.
#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <WebKit/WebKit.h>
#import <Accelerate/Accelerate.h>
#import <objc/message.h>
#include <mach/mach_time.h>

#include "plat.h"
#include "web.h"

// ------------------------------------------------------------------ time

double web_now_ms(void) {
    static mach_timebase_info_data_t tb;
    if (tb.denom == 0) mach_timebase_info(&tb);
    return (double)mach_absolute_time() * tb.numer / tb.denom / 1e6;
}

// ------------------------------------------------------------------ the event queue

typedef struct QueuedEvent {
    struct QueuedEvent *next;
    WebEventHead head;
    uint8_t payload[];
} QueuedEvent;

static QueuedEvent *queue_first, *queue_last;
static uint32_t queue_count;

void web_push_event(uint32_t kind, uint32_t view, uint64_t id, uint32_t flag, uint32_t extra, const void *payload, size_t len) {
    QueuedEvent *e = malloc(sizeof(QueuedEvent) + len);
    if (!e) return;
    e->next = NULL;
    e->head = (WebEventHead){.kind = kind, .view = view, .id = id, .flag = flag, .extra = extra, .len = len};
    if (len) memcpy(e->payload, payload, len);
    if (queue_last) queue_last->next = e; else queue_first = e;
    queue_last = e;
    queue_count++;
    CFRunLoopStop(CFRunLoopGetMain());
}

static void push_str(uint32_t kind, uint32_t view, uint64_t id, uint32_t flag, uint32_t extra, NSString *s) {
    NSData *d = [s ?: @"" dataUsingEncoding:NSUTF8StringEncoding];
    web_push_event(kind, view, id, flag, extra, d.bytes, d.length);
}

int64_t web_next_event(WebEventHead *head, uint8_t *payload, size_t cap) {
    QueuedEvent *e = queue_first;
    if (!e) return 0;
    if (e->head.len > cap) return -(int64_t)e->head.len;
    *head = e->head;
    if (e->head.len) memcpy(payload, e->payload, e->head.len);
    queue_first = e->next;
    if (!queue_first) queue_last = NULL;
    queue_count--;
    free(e);
    return 1;
}

static NSString *str_of(const uint8_t *p, size_t n) {
    if (!n) return @"";
    return [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding] ?: @"";
}

static NSString *json_of(id value) {
    if (!value) return @"null";
    if (![NSJSONSerialization isValidJSONObject:@[ value ]]) return nil;
    NSData *d = [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingFragmentsAllowed error:nil];
    return d ? [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] : nil;
}

static NSString *json_string(NSString *s) { return json_of(s ?: @"") ?: @"\"\""; }

// ------------------------------------------------------------------ windows and views

@interface TmdrWindow : NSWindow
@end
@implementation TmdrWindow
- (BOOL)isKeyWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
- (BOOL)isVisible { return YES; }
- (NSWindowOcclusionState)occlusionState { return NSWindowOcclusionStateVisible; }
@end

@interface TmdrView : WKWebView
@property uint32_t vid;
@property uint32_t role;
@property int32_t pending;     // back/forward index of a traversal not yet committed, or -1
@property uint32_t expect;     // navigations started here, allowed without asking
@property BOOL provisional;
@property(copy) NSURL *lastURL;
@property(strong) TmdrWindow *window_;
@end
@implementation TmdrView
@end

static NSMutableDictionary<NSNumber *, TmdrView *> *views;
// Closed views are kept: deallocating a WKWebView soon after it was made throws in WebKit's Screen Time observer
// (macOS 26.6). A closed view has loaded about:blank, so its WebContent process holds little.
static NSMutableArray<TmdrView *> *graveyard;
static uint32_t next_view = 1;
static uint64_t next_id = 1;
static NSMutableDictionary<NSNumber *, id> *pending_calls;     // call -> reply block
static NSMutableSet<NSNumber *> *sync_calls;                    // calls answered through prompt()
static NSMutableDictionary<NSNumber *, id<WKURLSchemeTask>> *tasks;
static NSMutableDictionary<NSNumber *, TmdrView *> *task_views;
static NSMutableDictionary<NSNumber *, id> *pending_navs;      // nav -> decision block
static NSMutableDictionary<NSNumber *, NSURL *> *nav_urls;
static NSMutableDictionary<NSNumber *, NSNumber *> *nav_new_window;
static NSMutableDictionary<NSNumber *, TmdrView *> *nav_views;
static WKContentWorld *isolated;

static TmdrView *view_of(uint32_t vid) { return views[@(vid)]; }

@interface TmdrHost : NSObject <WKNavigationDelegate, WKUIDelegate, WKURLSchemeHandler, WKScriptMessageHandler,
                                WKScriptMessageHandlerWithReply>
@end

static TmdrHost *host;

@implementation TmdrHost

// ---- engine channel
- (void)userContentController:(WKUserContentController *)u
      didReceiveScriptMessage:(WKScriptMessage *)m
                 replyHandler:(void (^)(id, NSString *))reply {
    NSString *json = json_of(m.body);
    if (!json) {
        reply(nil, @"tmdr: the call's arguments are not JSON");
        return;
    }
    uint64_t call = next_id++;
    pending_calls[@(call)] = [reply copy];
    push_str(WEB_EV_CALL, ((TmdrView *)m.webView).vid, call, 0, 0, json);
}

- (void)webView:(WKWebView *)w
    runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
                              defaultText:(NSString *)text
                         initiatedByFrame:(WKFrameInfo *)frame
                        completionHandler:(void (^)(NSString *))done {
    if (![prompt isEqualToString:@"tmdr-sync"]) {
        done(nil);
        return;
    }
    uint64_t call = next_id++;
    pending_calls[@(call)] = [done copy];
    [sync_calls addObject:@(call)];
    push_str(WEB_EV_CALL, ((TmdrView *)w).vid, call, 1, 0, text);
}

- (void)webView:(WKWebView *)w
    runJavaScriptAlertPanelWithMessage:(NSString *)message
                      initiatedByFrame:(WKFrameInfo *)frame
                     completionHandler:(void (^)(void))done {
    done();
}

- (void)webView:(WKWebView *)w
    runJavaScriptConfirmPanelWithMessage:(NSString *)message
                        initiatedByFrame:(WKFrameInfo *)frame
                       completionHandler:(void (^)(BOOL))done {
    done(NO);
}

// ---- the page script
- (void)userContentController:(WKUserContentController *)u didReceiveScriptMessage:(WKScriptMessage *)m {
    NSString *json = json_of(m.body);
    if (json) push_str(WEB_EV_PAGE_SAID, ((TmdrView *)m.webView).vid, 0, 0, 0, json);
}

// ---- scheme tasks
- (void)webView:(WKWebView *)w startURLSchemeTask:(id<WKURLSchemeTask>)task {
    uint64_t t = next_id++;
    tasks[@(t)] = task;
    task_views[@(t)] = (TmdrView *)w;
    push_str(WEB_EV_REQUEST, ((TmdrView *)w).vid, t, 0, 0, task.request.URL.absoluteString);
}

- (void)webView:(WKWebView *)w stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    for (NSNumber *k in tasks.allKeys) {
        if (tasks[k] == task) {
            [tasks removeObjectForKey:k];
            [task_views removeObjectForKey:k];
            web_push_event(WEB_EV_REQUEST_STOPPED, ((TmdrView *)w).vid, k.unsignedLongLongValue, 0, 0, NULL, 0);
        }
    }
}

// ---- navigation
- (void)webView:(WKWebView *)w
    decidePolicyForNavigationAction:(WKNavigationAction *)a
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    TmdrView *v = (TmdrView *)w;
    if (a.targetFrame && !a.targetFrame.isMainFrame) {
        decide(WKNavigationActionPolicyAllow);
        return;
    }
    if (v.role != WEB_ROLE_PAGE) {
        decide(WKNavigationActionPolicyAllow);
        return;
    }
    if (v.expect > 0 && a.targetFrame) {
        v.expect--;
        decide(WKNavigationActionPolicyAllow);
        return;
    }
    uint32_t kind = 3;
    switch (a.navigationType) {
    case WKNavigationTypeLinkActivated: kind = 0; break;
    case WKNavigationTypeBackForward: kind = 1; break;
    case WKNavigationTypeReload: kind = 2; break;
    default: kind = 3; break;
    }
    uint64_t nav = next_id++;
    pending_navs[@(nav)] = [decide copy];
    nav_urls[@(nav)] = a.request.URL;
    nav_new_window[@(nav)] = @(a.targetFrame == nil);
    nav_views[@(nav)] = v;
    push_str(WEB_EV_NAV_ASKED, v.vid, nav, kind, a.targetFrame == nil, a.request.URL.absoluteString);
}

- (void)webView:(WKWebView *)w didStartProvisionalNavigation:(WKNavigation *)n {
    TmdrView *v = (TmdrView *)w;
    v.provisional = YES;
    web_push_event(WEB_EV_NAV_STARTED, v.vid, 0, 0, 0, NULL, 0);
}

- (void)webView:(WKWebView *)w didCommitNavigation:(WKNavigation *)n {
    TmdrView *v = (TmdrView *)w;
    v.provisional = NO;
    v.pending = -1;
    v.lastURL = w.URL;
    push_str(WEB_EV_NAV_COMMITTED, v.vid, 0, 0, 0, w.URL.absoluteString);
}

- (void)webView:(WKWebView *)w didFinishNavigation:(WKNavigation *)n {
    web_push_event(WEB_EV_NAV_FINISHED, ((TmdrView *)w).vid, 0, 0, 0, NULL, 0);
}

static void failed(TmdrView *v, NSError *e) {
    v.provisional = NO;
    v.pending = -1;
    push_str(WEB_EV_NAV_FAILED, v.vid, 0, 0, 0, e.userInfo[NSURLErrorFailingURLStringErrorKey] ?: v.URL.absoluteString);
}

- (void)webView:(WKWebView *)w didFailProvisionalNavigation:(WKNavigation *)n withError:(NSError *)e {
    failed((TmdrView *)w, e);
}

- (void)webView:(WKWebView *)w didFailNavigation:(WKNavigation *)n withError:(NSError *)e {
    failed((TmdrView *)w, e);
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)w {
    web_push_event(WEB_EV_PROCESS_GONE, ((TmdrView *)w).vid, 0, 0, 0, NULL, 0);
}

static NSString *without_fragment(NSURL *u) {
    NSString *s = u.absoluteString ?: @"";
    NSRange hash = [s rangeOfString:@"#"];
    return hash.location == NSNotFound ? s : [s substringToIndex:hash.location];
}

// Same-document navigation: the page runs no scripts of its own, so only the fragment can change without a commit.
- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object change:(NSDictionary *)change context:(void *)ctx {
    TmdrView *v = (TmdrView *)object;
    NSURL *url = v.URL;
    if (v.provisional || !url || !v.lastURL || [url isEqual:v.lastURL]) return;
    if (![without_fragment(url) isEqualToString:without_fragment(v.lastURL)]) return;
    v.lastURL = url;
    v.pending = -1;
    push_str(WEB_EV_NAV_IN_PAGE, v.vid, 0, 0, 0, url.absoluteString);
}

@end

// ------------------------------------------------------------------ run loop and fds

typedef struct {
    dispatch_source_t source;
    uint32_t token;
    BOOL suspended;
} FdWatch;

static NSMutableDictionary<NSNumber *, NSValue *> *fd_watches;

int32_t web_start(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [NSApp finishLaunching];
        views = [NSMutableDictionary new];
        pending_calls = [NSMutableDictionary new];
        sync_calls = [NSMutableSet new];
        tasks = [NSMutableDictionary new];
        task_views = [NSMutableDictionary new];
        pending_navs = [NSMutableDictionary new];
        nav_urls = [NSMutableDictionary new];
        nav_new_window = [NSMutableDictionary new];
        nav_views = [NSMutableDictionary new];
        fd_watches = [NSMutableDictionary new];
        isolated = [WKContentWorld worldWithName:@"tmdr"];
        host = [TmdrHost new];
        return 0;
    }
}

static void rearm(void) {
    for (NSNumber *k in fd_watches) {
        FdWatch *w = (FdWatch *)[fd_watches[k] pointerValue];
        if (w->suspended) {
            w->suspended = NO;
            dispatch_resume(w->source);
        }
    }
}

uint32_t web_wait(uint32_t timeout_ms) {
    @autoreleasepool {
        rearm();
        double end = web_now_ms() + timeout_ms;
        while (!queue_count) {
            double left = end - web_now_ms();
            if (left <= 0) break;
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, left / 1000.0, true);
        }
        return queue_count;
    }
}

int32_t web_watch_fd(int32_t fd, uint32_t token) {
    if (fd_watches[@(fd)]) return -1;
    FdWatch *w = calloc(1, sizeof(FdWatch));
    w->token = token;
    w->source = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)fd, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(w->source, ^{
      if (w->suspended) return;
      w->suspended = YES;
      dispatch_suspend(w->source);
      web_push_event(WEB_EV_FD_READY, 0, w->token, 0, 0, NULL, 0);
    });
    fd_watches[@(fd)] = [NSValue valueWithPointer:w];
    dispatch_resume(w->source);
    return 0;
}

void web_unwatch_fd(int32_t fd) {
    NSValue *box = fd_watches[@(fd)];
    if (!box) return;
    FdWatch *w = (FdWatch *)box.pointerValue;
    [fd_watches removeObjectForKey:@(fd)];
    dispatch_source_cancel(w->source);
    if (w->suspended) dispatch_resume(w->source);
    w->source = nil;
    // The handler block may still hold w until the cancel lands; leak the few bytes rather than race.
}

// ------------------------------------------------------------------ views

uint32_t web_open(uint32_t role, const WebGeometry *g, const uint8_t *scheme, size_t scheme_len, const uint8_t *user_script,
                  size_t user_script_len) {
    @autoreleasepool {
        WKWebViewConfiguration *cfg = [WKWebViewConfiguration new];
        cfg.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        NSString *sch = str_of(scheme, scheme_len);
        if (sch.length) [cfg setURLSchemeHandler:host forURLScheme:sch];
        if (role == WEB_ROLE_ENGINE) {
            [cfg.userContentController addScriptMessageHandlerWithReply:host contentWorld:WKContentWorld.pageWorld name:@"call"];
        }
        if (role == WEB_ROLE_PAGE) {
            [cfg.userContentController addScriptMessageHandler:host contentWorld:isolated name:@"tmdr"];
            if (user_script_len) {
                WKUserScript *us = [[WKUserScript alloc] initWithSource:str_of(user_script, user_script_len)
                                                          injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                                                       forMainFrameOnly:YES
                                                         inContentWorld:isolated];
                [cfg.userContentController addUserScript:us];
            }
        }
        NSRect frame = NSMakeRect(0, 0, g->css_w ?: 100, g->css_h ?: 100);
        TmdrWindow *win = [[TmdrWindow alloc] initWithContentRect:frame
                                                        styleMask:NSWindowStyleMaskBorderless
                                                          backing:NSBackingStoreBuffered
                                                            defer:NO];
        win.releasedWhenClosed = NO;
        win.acceptsMouseMovedEvents = YES;
        TmdrView *v = [[TmdrView alloc] initWithFrame:frame configuration:cfg];
        v.vid = next_view++;
        v.role = role;
        v.pending = -1;
        v.window_ = win;
        v.navigationDelegate = host;
        v.UIDelegate = host;
        if (getenv("TMDR_INSPECT")) {
            if (@available(macOS 13.3, *)) v.inspectable = YES;
        }
        win.contentView = v;
        [win makeFirstResponder:v];
        [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidChangeOcclusionStateNotification object:win];
        [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidBecomeKeyNotification object:win];
        [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidBecomeMainNotification object:win];
        if (role == WEB_ROLE_PAGE) [v addObserver:host forKeyPath:@"URL" options:0 context:NULL];
        views[@(v.vid)] = v;
        return v.vid;
    }
}

void web_close(uint32_t vid) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return;
        if (v.role == WEB_ROLE_PAGE) [v removeObserver:host forKeyPath:@"URL"];
        [v stopLoading];
        v.navigationDelegate = nil;
        v.UIDelegate = nil;
        [v.configuration.userContentController removeAllScriptMessageHandlers];
        [v loadHTMLString:@"" baseURL:nil];
        [views removeObjectForKey:@(vid)];
        if (!graveyard) graveyard = [NSMutableArray new];
        [graveyard addObject:v];
    }
}

void web_resize(uint32_t vid, const WebGeometry *g) {
    TmdrView *v = view_of(vid);
    if (!v) return;
    NSRect frame = NSMakeRect(0, 0, g->css_w, g->css_h);
    [v.window_ setContentSize:frame.size];
    v.frame = frame;
}

void web_set_dark(uint32_t vid, uint32_t dark) {
    TmdrView *v = view_of(vid);
    if (!v) return;
    v.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
}

void web_load_url(uint32_t vid, const uint8_t *url, size_t len) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        NSURL *u = [NSURL URLWithString:str_of(url, len)];
        if (!v || !u) return;
        v.expect++;
        [v loadRequest:[NSURLRequest requestWithURL:u]];
    }
}

void web_load_html(uint32_t vid, const uint8_t *html, size_t len, const uint8_t *base, size_t base_len) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return;
        v.expect++;
        [v loadHTMLString:str_of(html, len) baseURL:[NSURL URLWithString:str_of(base, base_len)]];
    }
}

void web_reload(uint32_t vid) {
    TmdrView *v = view_of(vid);
    if (!v) return;
    v.expect++;
    [v reload];
}

int32_t web_go_to(uint32_t vid, uint32_t index) {
    TmdrView *v = view_of(vid);
    if (!v) return -1;
    WKBackForwardList *list = v.backForwardList;
    NSInteger at = (NSInteger)index - (NSInteger)list.backList.count;
    WKBackForwardListItem *item = [list itemAtIndex:at];
    if (!item) return -1;
    if (at == 0) return 0;
    v.pending = (int32_t)index;
    v.expect++;
    [v goToBackForwardListItem:item];
    return 0;
}

int64_t web_history(uint32_t vid, uint8_t *out, size_t cap) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return -1;
        WKBackForwardList *list = v.backForwardList;
        NSMutableArray *urls = [NSMutableArray new];
        for (WKBackForwardListItem *i in list.backList) [urls addObject:i.URL.absoluteString ?: @""];
        NSInteger active = urls.count;
        if (list.currentItem) [urls addObject:list.currentItem.URL.absoluteString ?: @""];
        else if (v.URL) [urls addObject:v.URL.absoluteString];
        for (WKBackForwardListItem *i in list.forwardList) [urls addObject:i.URL.absoluteString ?: @""];
        if (v.pending >= 0 && v.pending < (int32_t)urls.count) active = v.pending;
        NSString *json = json_of(@{@"active" : @(active), @"urls" : urls});
        NSData *d = [json dataUsingEncoding:NSUTF8StringEncoding];
        if (d.length > cap) return -(int64_t)d.length;
        memcpy(out, d.bytes, d.length);
        return (int64_t)d.length;
    }
}

// ------------------------------------------------------------------ scripts

static NSString *error_text(NSError *e) {
    NSString *m = e.userInfo[@"WKJavaScriptExceptionMessage"];
    return m ?: (e.localizedDescription ?: @"script failed");
}

void web_eval(uint32_t vid, uint32_t world, uint32_t raw, const uint8_t *script, size_t len, uint64_t request) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) {
            push_str(WEB_EV_EVALUATED, vid, request, 0, 0, @"the view is closed");
            return;
        }
        WKContentWorld *w = world ? isolated : WKContentWorld.pageWorld;
        NSString *src = str_of(script, len);
        if (raw) {
            [v evaluateJavaScript:[src stringByAppendingString:@"\n;void 0"]
                          inFrame:nil
                   inContentWorld:w
                completionHandler:^(id value, NSError *e) {
                  if (e) push_str(WEB_EV_EVALUATED, vid, request, 0, 0, error_text(e));
                  else push_str(WEB_EV_EVALUATED, vid, request, 1, 0, @"null");
                }];
            return;
        }
        NSString *body = @"const v = await (0, eval)(__tmdr_src); const j = v === undefined ? undefined : JSON.stringify(v);"
                         @" return j === undefined ? 'null' : j;";
        [v callAsyncJavaScript:body
                     arguments:@{@"__tmdr_src" : src}
                       inFrame:nil
                inContentWorld:w
             completionHandler:^(id value, NSError *e) {
               if (e) push_str(WEB_EV_EVALUATED, vid, request, 0, 0, error_text(e));
               else push_str(WEB_EV_EVALUATED, vid, request, 1, 0, [value isKindOfClass:NSString.class] ? value : @"null");
             }];
    }
}

void web_post(uint32_t vid, const uint8_t *events_json, size_t len) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return;
        NSString *src = [NSString stringWithFormat:@"globalThis.__tmdr && __tmdr.dispatch(%@);void 0", str_of(events_json, len)];
        [v evaluateJavaScript:src inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
    }
}

void web_reply(uint64_t call, uint32_t ok, const uint8_t *json, size_t len) {
    @autoreleasepool {
        id block = pending_calls[@(call)];
        if (!block) return;
        [pending_calls removeObjectForKey:@(call)];
        NSString *text = str_of(json, len);
        if ([sync_calls containsObject:@(call)]) {
            [sync_calls removeObject:@(call)];
            NSString *answer = ok ? [NSString stringWithFormat:@"{\"ok\":%@}", len ? text : @"null"]
                                  : [NSString stringWithFormat:@"{\"err\":%@}", json_string(text)];
            ((void (^)(NSString *))block)(answer);
            return;
        }
        void (^reply)(id, NSString *) = block;
        if (!ok) {
            reply(nil, text.length ? text : @"failed");
            return;
        }
        NSData *d = [text dataUsingEncoding:NSUTF8StringEncoding];
        id value = d.length ? [NSJSONSerialization JSONObjectWithData:d options:NSJSONReadingFragmentsAllowed error:nil] : nil;
        reply(value ?: [NSNull null], nil);
    }
}

// ------------------------------------------------------------------ scheme tasks and navigation

static void respond(uint64_t t, NSInteger status, NSDictionary *headers, NSData *body) {
    id<WKURLSchemeTask> task = tasks[@(t)];
    if (!task) return;
    [tasks removeObjectForKey:@(t)];
    [task_views removeObjectForKey:@(t)];
    NSMutableDictionary *h = [headers mutableCopy] ?: [NSMutableDictionary new];
    h[@"Content-Length"] = [@(body.length) stringValue];
    NSHTTPURLResponse *r = [[NSHTTPURLResponse alloc] initWithURL:task.request.URL
                                                       statusCode:status
                                                      HTTPVersion:@"HTTP/1.1"
                                                     headerFields:h];
    @try {
        [task didReceiveResponse:r];
        if (body.length) [task didReceiveData:body];
        [task didFinish];
    } @catch (NSException *e) {
        // The view stopped the task between the check and the answer.
    }
}

void web_respond(uint64_t task, uint32_t status, const uint8_t *headers_json, size_t headers_len, const uint8_t *body,
                 size_t body_len) {
    @autoreleasepool {
        NSDictionary *h = nil;
        if (headers_len) {
            NSData *hd = [NSData dataWithBytes:headers_json length:headers_len];
            id parsed = [NSJSONSerialization JSONObjectWithData:hd options:0 error:nil];
            if ([parsed isKindOfClass:NSDictionary.class]) h = parsed;
        }
        respond(task, status, h, [NSData dataWithBytes:body length:body_len]);
    }
}

void web_respond_file(uint64_t task, const uint8_t *path, size_t path_len) {
    @autoreleasepool {
        NSString *p = str_of(path, path_len);
        NSData *d = [NSData dataWithContentsOfFile:p options:NSDataReadingMappedIfSafe error:nil];
        if (!d) {
            respond(task, 404, @{@"Content-Type" : @"text/plain; charset=utf-8"}, [NSData data]);
            return;
        }
        UTType *type = [UTType typeWithFilenameExtension:p.pathExtension];
        NSString *mime = type.preferredMIMEType ?: @"application/octet-stream";
        respond(task, 200, @{@"Content-Type" : mime, @"Cache-Control" : @"no-store"}, d);
    }
}

void web_decide(uint64_t nav, uint32_t allow) {
    @autoreleasepool {
        void (^decide)(WKNavigationActionPolicy) = pending_navs[@(nav)];
        if (!decide) return;
        NSURL *url = nav_urls[@(nav)];
        BOOL newWindow = [nav_new_window[@(nav)] boolValue];
        TmdrView *v = nav_views[@(nav)];
        [pending_navs removeObjectForKey:@(nav)];
        [nav_urls removeObjectForKey:@(nav)];
        [nav_new_window removeObjectForKey:@(nav)];
        [nav_views removeObjectForKey:@(nav)];
        if (allow && newWindow) {
            decide(WKNavigationActionPolicyCancel);
            if (v && url) {
                v.expect++;
                [v loadRequest:[NSURLRequest requestWithURL:url]];
            }
            return;
        }
        decide(allow ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    }
}

// ------------------------------------------------------------------ input

static NSEventModifierFlags flags_of(uint32_t mods) {
    NSEventModifierFlags f = 0;
    if (mods & 1) f |= NSEventModifierFlagShift;
    if (mods & 2) f |= NSEventModifierFlagOption;
    if (mods & 4) f |= NSEventModifierFlagControl;
    if (mods & 8) f |= NSEventModifierFlagCommand;
    return f;
}

static NSEvent *mouse_event(TmdrView *v, NSEventType type, const WebPointer *p, double x, double y) {
    NSPoint at = NSMakePoint(x, v.bounds.size.height - y);
    return [NSEvent mouseEventWithType:type
                              location:at
                         modifierFlags:flags_of(p->mods)
                             timestamp:[NSProcessInfo processInfo].systemUptime
                          windowNumber:v.window_.windowNumber
                               context:nil
                           eventNumber:0
                            clickCount:p->clicks
                              pressure:(type == NSEventTypeLeftMouseDown || type == NSEventTypeLeftMouseDragged) ? 1 : 0];
}

static void hover(TmdrView *v, const WebPointer *p, double x, double y) {
    static int spi = -1;
    if (spi < 0) spi = getenv("TMDR_HOVER_SPI") != NULL;
    SEL sel = NSSelectorFromString(@"_simulateMouseMove:");
    if (spi && [v respondsToSelector:sel]) {
        ((void (*)(id, SEL, id))objc_msgSend)(v, sel, mouse_event(v, NSEventTypeMouseMoved, p, x, y));
        return;
    }
    [v otherMouseDragged:mouse_event(v, NSEventTypeOtherMouseDragged, p, x, y)];
}

void web_pointer(uint32_t vid, const WebPointer *p) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return;
        switch (p->kind) {
        case WEB_POINTER_MOVE: hover(v, p, p->x, p->y); break;
        case WEB_POINTER_LEAVE: hover(v, p, -10000, -10000); break;
        case WEB_POINTER_DOWN:
            if (p->button == 0) [v mouseDown:mouse_event(v, NSEventTypeLeftMouseDown, p, p->x, p->y)];
            else if (p->button == 2) [v rightMouseDown:mouse_event(v, NSEventTypeRightMouseDown, p, p->x, p->y)];
            else [v otherMouseDown:mouse_event(v, NSEventTypeOtherMouseDown, p, p->x, p->y)];
            break;
        case WEB_POINTER_UP:
            if (p->button == 0) [v mouseUp:mouse_event(v, NSEventTypeLeftMouseUp, p, p->x, p->y)];
            else if (p->button == 2) [v rightMouseUp:mouse_event(v, NSEventTypeRightMouseUp, p, p->x, p->y)];
            else [v otherMouseUp:mouse_event(v, NSEventTypeOtherMouseUp, p, p->x, p->y)];
            break;
        case WEB_POINTER_DRAG:
            if (p->button == 0) [v mouseDragged:mouse_event(v, NSEventTypeLeftMouseDragged, p, p->x, p->y)];
            else if (p->button == 2) [v rightMouseDragged:mouse_event(v, NSEventTypeRightMouseDragged, p, p->x, p->y)];
            else [v otherMouseDragged:mouse_event(v, NSEventTypeOtherMouseDragged, p, p->x, p->y)];
            break;
        }
    }
}

// tmdr's neutral key codes (keys.blood) for keys that are not a character.
enum {
    K_INSERT = 57348, K_DELETE = 57349, K_LEFT = 57350, K_RIGHT = 57351, K_UP = 57352, K_DOWN = 57353,
    K_PAGE_UP = 57354, K_PAGE_DOWN = 57355, K_HOME = 57356, K_END = 57357, K_F1 = 57364,
};

typedef struct {
    uint32_t code;
    uint16_t mac;
    unichar ch;
} SpecialKey;

static const SpecialKey SPECIAL[] = {
    {13, 36, '\r'}, {9, 48, '\t'}, {127, 51, 0x7f}, {27, 53, 0x1b}, {32, 49, ' '},
    {K_INSERT, 114, NSInsertFunctionKey}, {K_DELETE, 117, NSDeleteFunctionKey},
    {K_LEFT, 123, NSLeftArrowFunctionKey}, {K_RIGHT, 124, NSRightArrowFunctionKey},
    {K_UP, 126, NSUpArrowFunctionKey}, {K_DOWN, 125, NSDownArrowFunctionKey},
    {K_PAGE_UP, 116, NSPageUpFunctionKey}, {K_PAGE_DOWN, 121, NSPageDownFunctionKey},
    {K_HOME, 115, NSHomeFunctionKey}, {K_END, 119, NSEndFunctionKey},
    {K_F1 + 0, 122, NSF1FunctionKey}, {K_F1 + 1, 120, NSF2FunctionKey}, {K_F1 + 2, 99, NSF3FunctionKey},
    {K_F1 + 3, 118, NSF4FunctionKey}, {K_F1 + 4, 96, NSF5FunctionKey}, {K_F1 + 5, 97, NSF6FunctionKey},
    {K_F1 + 6, 98, NSF7FunctionKey}, {K_F1 + 7, 100, NSF8FunctionKey}, {K_F1 + 8, 101, NSF9FunctionKey},
    {K_F1 + 9, 109, NSF10FunctionKey}, {K_F1 + 10, 103, NSF11FunctionKey}, {K_F1 + 11, 111, NSF12FunctionKey},
};

// ANSI key codes of a US layout, by character.
static uint16_t mac_code_of(uint32_t c) {
    static const char *rows = "asdfhgzxcv\0bqweryt123465=97-8]ou[ip\0lj'k;\\,/nm.\0\0`";
    if (c >= 'A' && c <= 'Z') c += 32;
    for (uint16_t i = 0; i < 51; i++) {
        if (rows[i] && (uint32_t)(unsigned char)rows[i] == c) return i;
    }
    return 0xffff;
}

void web_key(uint32_t vid, const WebKey *k, const uint8_t *text, size_t text_len) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return;
        NSEventModifierFlags flags = flags_of(k->mods);
        uint16_t mac = 0xffff;
        NSString *base = nil;
        for (size_t i = 0; i < sizeof SPECIAL / sizeof SPECIAL[0]; i++) {
            if (SPECIAL[i].code == k->code) {
                mac = SPECIAL[i].mac;
                base = [NSString stringWithCharacters:&SPECIAL[i].ch length:1];
                if (SPECIAL[i].ch >= 0xF700) flags |= NSEventModifierFlagFunction;
                if (k->code >= K_LEFT && k->code <= K_DOWN) flags |= NSEventModifierFlagNumericPad;
                break;
            }
        }
        if (!base) {
            mac = mac_code_of(k->code);
            uint32_t c = k->code;
            base = [[NSString alloc] initWithBytes:&c length:4 encoding:NSUTF32LittleEndianStringEncoding] ?: @"";
        }
        NSString *chars = text_len ? str_of(text, text_len) : base;
        if (!text_len && (k->mods & 4) && k->code >= 'a' && k->code <= 'z') {
            unichar ctl = (unichar)(k->code - 'a' + 1);
            chars = [NSString stringWithCharacters:&ctl length:1];
        }
        NSEvent *e = [NSEvent keyEventWithType:k->kind == WEB_KEY_UP ? NSEventTypeKeyUp : NSEventTypeKeyDown
                                      location:NSZeroPoint
                                 modifierFlags:flags
                                     timestamp:[NSProcessInfo processInfo].systemUptime
                                  windowNumber:v.window_.windowNumber
                                       context:nil
                                    characters:chars
                   charactersIgnoringModifiers:base
                                     isARepeat:k->repeat != 0
                                       keyCode:mac == 0xffff ? 0 : mac];
        if (k->kind == WEB_KEY_UP) [v keyUp:e];
        else [v keyDown:e];
    }
}

void web_insert_text(uint32_t vid, const uint8_t *text, size_t text_len) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return;
        [v callAsyncJavaScript:@"document.execCommand('insertText', false, s)"
                     arguments:@{@"s" : str_of(text, text_len)}
                       inFrame:nil
                inContentWorld:isolated
             completionHandler:nil];
    }
}

// ------------------------------------------------------------------ frames

// The bitmap of a snapshot as RGBA rows in `rgba` (at most `cap` bytes).
static int32_t rgba_of(NSImage *image, uint8_t *rgba, size_t cap, size_t *w_out, size_t *h_out) {
    CGImageRef cg = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (!cg) return -4;
    size_t w = CGImageGetWidth(cg), h = CGImageGetHeight(cg);
    *w_out = w;
    *h_out = h;
    if (w * h * 4 > cap) return -5;
    // WebKit's snapshots are 8-bit BGRA, premultiplied: their bytes reordered are the frame, a third of the time
    // drawing them into an RGBA context takes. Any other layout is drawn.
    CGBitmapInfo info = CGImageGetBitmapInfo(cg);
    CGImageAlphaInfo alpha = info & kCGBitmapAlphaInfoMask;
    BOOL bgra = CGImageGetBitsPerComponent(cg) == 8 && CGImageGetBitsPerPixel(cg) == 32 &&
                (info & kCGBitmapByteOrderMask) == kCGBitmapByteOrder32Little &&
                (alpha == kCGImageAlphaPremultipliedFirst || alpha == kCGImageAlphaNoneSkipFirst);
    CFDataRef data = bgra ? CGDataProviderCopyData(CGImageGetDataProvider(cg)) : NULL;
    if (data && (size_t)CFDataGetLength(data) >= CGImageGetBytesPerRow(cg) * (h - 1) + w * 4) {
        vImage_Buffer from = {(void *)CFDataGetBytePtr(data), h, w, CGImageGetBytesPerRow(cg)};
        vImage_Buffer to = {rgba, h, w, w * 4};
        const uint8_t order[4] = {2, 1, 0, 3};
        vImagePermuteChannels_ARGB8888(&from, &to, order, kvImageNoFlags);
        if (alpha == kCGImageAlphaNoneSkipFirst) {
            for (size_t i = 3; i < w * h * 4; i += 4) rgba[i] = 255;
        }
        CFRelease(data);
    } else {
        if (data) CFRelease(data);
        CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
        CGContextRef ctx =
            CGBitmapContextCreate(rgba, w, h, 8, w * 4, rgb, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        CGColorSpaceRelease(rgb);
        if (!ctx) return -6;
        CGContextSetBlendMode(ctx, kCGBlendModeCopy);
        CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), cg);
        CGContextRelease(ctx);
    }
    return 0;
}

int32_t web_snapshot(uint32_t vid, const WebRect *rect, uint8_t *rgba, size_t cap, WebFrameInfo *out) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) return -1;
        double t0 = web_now_ms();
        double backing = v.window_.backingScaleFactor ?: 1;
        WKSnapshotConfiguration *c = [WKSnapshotConfiguration new];
        if (rect->w > 0) c.rect = NSMakeRect(rect->x, rect->y, rect->w, rect->h);
        if (out->px_w > 0) c.snapshotWidth = @(out->px_w / backing);
        c.afterScreenUpdates = YES;
        __block NSImage *image = nil;
        __block BOOL done = NO;
        [v takeSnapshotWithConfiguration:c
                       completionHandler:^(NSImage *img, NSError *e) {
                         image = img;
                         done = YES;
                       }];
        double end = t0 + 5000;
        while (!done && web_now_ms() < end) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.002, true);
        if (!done) return -2;
        if (!image) return -3;
        size_t w = 0, h = 0;
        int32_t rc = rgba_of(image, rgba, cap, &w, &h);
        if (rc != 0) return rc;
        out->width = (uint32_t)w;
        out->height = (uint32_t)h;
        out->ms = web_now_ms() - t0;
        out->backing = backing;
        return 0;
    }
}

// ---- snapshots taken elsewhere in the page (web_peek)

@interface TmdrPeek : NSObject
@property uint64_t request;
@property uint32_t view;
@property uint32_t skip, rows, x0, x1;
@property double started;
@property int left;           // answers still to come: before, the snapshot, after
@property(strong) id before, after;
@property(strong) NSImage *image;
@property(strong) NSString *error;
@property(copy) NSString *shm;
@property BOOL shm_made;
@property uint8_t *rgba;
@property uint64_t *hashes;   // the whole rows', then the masked ones
@property size_t w, h;           // of the rows that count
@property double ms;
@end
@implementation TmdrPeek
- (void)dealloc {
    free(_rgba);
    free(_hashes);
}
@end

static NSMutableDictionary<NSNumber *, TmdrPeek *> *peeks;
static dispatch_queue_t peek_queue;
static _Atomic BOOL peek_stopped;

static void peek_pixels(TmdrPeek *k) {
    CGImageRef cg = [k.image CGImageForProposedRect:NULL context:nil hints:nil];
    size_t cap = cg ? CGImageGetWidth(cg) * CGImageGetHeight(cg) * 4 : 0;
    k.rgba = malloc(cap ?: 1);
    size_t w = 0, h = 0;
    if (!k.rgba || rgba_of(k.image, k.rgba, cap, &w, &h) != 0) {
        k.error = @"no pixels";
        return;
    }
    k.image = nil;
    if (h < (size_t)k.skip + k.rows || !k.rows) {
        k.error = @"too few rows";
        return;
    }
    k.w = w;
    k.h = k.rows;
    k.hashes = calloc(k.h * 2, sizeof(uint64_t));
    plat_row_hashes_split(k.rgba, w * h * 4, (uint32_t)w, k.skip, k.x0, k.x1, k.hashes, k.h, k.hashes + k.h, k.h);
    if (k.shm.length) {
        const char *name = k.shm.UTF8String;
        k.shm_made = plat_shm_put((const uint8_t *)name, strlen(name), k.rgba + k.skip * w * 4, w * k.h * 4) == 0;
    }
}

static void peek_answered(TmdrPeek *k) {
    if (--k.left > 0) return;
    void (^say)(void) = ^{
      k.ms = web_now_ms() - k.started;
      if (k.error) {
          push_str(WEB_EV_PEEKED, k.view, k.request, 0, 0, k.error);
          return;
      }
      peeks[@(k.request)] = k;
      push_str(WEB_EV_PEEKED, k.view, k.request, 1, k.shm_made, json_of(@[ k.before ?: NSNull.null, k.after ?: NSNull.null ]));
    };
    if (k.error || !k.image) {
        k.error = k.error ?: @"no snapshot";
        say();
        return;
    }
    dispatch_async(peek_queue, ^{
      @autoreleasepool {
          if (peek_stopped) return;
          peek_pixels(k);
      }
      dispatch_async(dispatch_get_main_queue(), say);
    });
}

void web_peek(uint32_t vid, const WebRect *rect, uint32_t px_w, uint32_t skip, uint32_t rows, uint32_t x0,
              uint32_t x1, const uint8_t *before, size_t before_len, const uint8_t *after, size_t after_len, const uint8_t *shm, size_t shm_len,
              uint64_t request) {
    @autoreleasepool {
        TmdrView *v = view_of(vid);
        if (!v) {
            push_str(WEB_EV_PEEKED, vid, request, 0, 0, @"the view is closed");
            return;
        }
        if (!peeks) {
            peeks = [NSMutableDictionary new];
            peek_queue = dispatch_queue_create("tmdr.peek", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
        }
        TmdrPeek *k = [TmdrPeek new];
        k.request = request;
        k.view = vid;
        k.skip = skip;
        k.rows = rows;
        k.x0 = x0;
        k.x1 = x1;
        k.started = web_now_ms();
        k.left = 3;
        k.shm = str_of(shm, shm_len);
        WKSnapshotConfiguration *c = [WKSnapshotConfiguration new];
        c.rect = NSMakeRect(rect->x, rect->y, rect->w, rect->h);
        c.snapshotWidth = @(px_w / (v.window_.backingScaleFactor ?: 1));
        [v evaluateJavaScript:str_of(before, before_len)
                      inFrame:nil
               inContentWorld:isolated
            completionHandler:^(id value, NSError *e) {
              k.before = value;
              if (e) k.error = error_text(e);
              peek_answered(k);
            }];
        [v takeSnapshotWithConfiguration:c
                       completionHandler:^(NSImage *img, NSError *e) {
                         k.image = img;
                         peek_answered(k);
                       }];
        [v evaluateJavaScript:str_of(after, after_len)
                      inFrame:nil
               inContentWorld:isolated
            completionHandler:^(id value, NSError *e) {
              k.after = value;
              if (e) k.error = error_text(e);
              peek_answered(k);
            }];
    }
}

int32_t web_peek_take(uint64_t request, uint64_t *hashes, size_t rows, uint64_t *masked, size_t masked_rows,
                      uint8_t *rgba, size_t cap, WebFrameInfo *out) {
    TmdrPeek *k = peeks[@(request)];
    if (!k) return -1;
    [peeks removeObjectForKey:@(request)];
    out->width = (uint32_t)k.w;
    out->height = (uint32_t)k.h;
    out->ms = k.ms;
    if (rows < k.h || masked_rows < k.h) return -5;
    memcpy(hashes, k.hashes, k.h * sizeof(uint64_t));
    memcpy(masked, k.hashes + k.h, k.h * sizeof(uint64_t));
    if (cap) {
        if (cap < k.w * k.h * 4) return -5;
        memcpy(rgba, k.rgba + k.skip * k.w * 4, k.w * k.h * 4);
    }
    return 0;
}

void web_peek_stop(void) {
    peek_stopped = YES;
    if (peek_queue) dispatch_sync(peek_queue, ^{
                    });
}
