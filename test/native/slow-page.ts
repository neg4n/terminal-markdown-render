import { stubLibrary } from './stub.ts';

// A page that is busy when a scroll reaches it, as on a loaded machine: from one wheel call on, nothing asked of the
// page is passed to WebKit for a while, and then everything is, in the order it was asked.

const MACOS = `
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#include <stdlib.h>

static NSMutableArray *waiting;
static BOOL held;
static int wheels;

static void pass(void (^request)(void)) {
    if (held) [waiting addObject:[request copy]];
    else request();
}

static void release(void) {
    held = NO;
    NSArray *requests = [waiting copy];
    [waiting removeAllObjects];
    for (void (^request)(void) in requests) request();
}

typedef void (*Snapshot)(id, SEL, id, id);
static Snapshot snapshot;
static void slow_snapshot(id self, SEL cmd, id configuration, id done) {
    id then = [done copy];
    pass(^{ snapshot(self, cmd, configuration, then); });
}

typedef void (*Evaluate)(id, SEL, id, id, id, id);
static Evaluate evaluate;
static void slow_evaluate(id self, SEL cmd, id script, id frame, id world, id done) {
    id then = [done copy];
    pass(^{ evaluate(self, cmd, script, frame, world, then); });
}

typedef void (*Call)(id, SEL, id, id, id, id, id);
static Call call;
static void slow_call(id self, SEL cmd, id body, NSDictionary *arguments, id frame, id world, id done) {
    id then = [done copy];
    if ([[arguments[@"__tmdr_src"] description] containsString:@"pageNative.wheel("] && ++wheels == atoi(getenv("TMDR_TEST_SLOW_WHEEL"))) {
        held = YES;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, atoi(getenv("TMDR_TEST_SLOW_MS")) * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ release(); });
    }
    pass(^{ call(self, cmd, body, arguments, frame, world, then); });
}

static IMP swap(SEL name, IMP with) { return method_setImplementation(class_getInstanceMethod(WKWebView.class, name), with); }

__attribute__((constructor)) static void install(void) {
    waiting = [NSMutableArray new];
    snapshot = (Snapshot)swap(@selector(takeSnapshotWithConfiguration:completionHandler:), (IMP)slow_snapshot);
    evaluate = (Evaluate)swap(@selector(evaluateJavaScript:inFrame:inContentWorld:completionHandler:), (IMP)slow_evaluate);
    call = (Call)swap(@selector(callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:), (IMP)slow_call);
}
`;

const LINUX = `
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <wpe/webkit.h>

typedef struct {
    int kind;
    WebKitWebView *view;
    char *script, *world;
    GVariant *arguments;
    int region, options;
    GAsyncReadyCallback done;
    void *data;
} Request;

static GQueue waiting = G_QUEUE_INIT;
static gboolean held;
static int wheels;

static void run(Request *r) {
    if (r->kind == 0) {
        static __typeof__(webkit_web_view_get_snapshot) *next;
        if (!next) next = dlsym(RTLD_NEXT, "webkit_web_view_get_snapshot");
        next(r->view, r->region, r->options, NULL, r->done, r->data);
    } else if (r->kind == 1) {
        static __typeof__(webkit_web_view_evaluate_javascript) *next;
        if (!next) next = dlsym(RTLD_NEXT, "webkit_web_view_evaluate_javascript");
        next(r->view, r->script, -1, r->world, NULL, NULL, r->done, r->data);
    } else {
        static __typeof__(webkit_web_view_call_async_javascript_function) *next;
        if (!next) next = dlsym(RTLD_NEXT, "webkit_web_view_call_async_javascript_function");
        next(r->view, r->script, -1, r->arguments, r->world, NULL, NULL, r->done, r->data);
        if (r->arguments) g_variant_unref(r->arguments);
    }
    g_object_unref(r->view);
    g_free(r->script);
    g_free(r->world);
    g_free(r);
}

static void pass(Request request) {
    Request *r = g_new(Request, 1);
    *r = request;
    g_object_ref(r->view);
    if (held) g_queue_push_tail(&waiting, r);
    else run(r);
}

static gboolean release_all(void *unused) {
    Request *r;
    held = FALSE;
    while ((r = g_queue_pop_head(&waiting))) run(r);
    return G_SOURCE_REMOVE;
}

void webkit_web_view_get_snapshot(WebKitWebView *view, WebKitSnapshotRegion region, WebKitSnapshotOptions options, GCancellable *c,
                                  GAsyncReadyCallback done, void *data) {
    pass((Request){.kind = 0, .view = view, .region = region, .options = options, .done = done, .data = data});
}

void webkit_web_view_evaluate_javascript(WebKitWebView *view, const char *script, gssize len, const char *world, const char *uri,
                                         GCancellable *c, GAsyncReadyCallback done, void *data) {
    pass((Request){.kind = 1, .view = view, .script = len < 0 ? g_strdup(script) : g_strndup(script, len), .world = g_strdup(world), .done = done, .data = data});
}

void webkit_web_view_call_async_javascript_function(WebKitWebView *view, const char *body, gssize len, GVariant *arguments,
                                                    const char *world, const char *uri, GCancellable *c, GAsyncReadyCallback done, void *data) {
    const char *source = "";
    if (arguments) g_variant_lookup(g_variant_ref_sink(arguments), "__tmdr_src", "&s", &source);
    if (strstr(source, "pageNative.wheel(") && ++wheels == atoi(getenv("TMDR_TEST_SLOW_WHEEL"))) {
        held = TRUE;
        g_timeout_add(atoi(getenv("TMDR_TEST_SLOW_MS")), release_all, NULL);
    }
    pass((Request){.kind = 2, .view = view, .script = len < 0 ? g_strdup(body) : g_strndup(body, len), .arguments = arguments, .world = g_strdup(world), .done = done, .data = data});
}
`;

/** The environment for a page that is busy for `ms` from the wheel call `wheel` on, the first being 1. */
export function slowPage(options: { readonly wheel: number; readonly ms: number }): Record<string, string> {
  return {
    ...stubLibrary({ macos: MACOS, linux: LINUX }),
    TMDR_TEST_SLOW_WHEEL: String(options.wheel),
    TMDR_TEST_SLOW_MS: String(options.ms),
  };
}
