import { stubLibrary } from './stub.ts';

// A page that is busy when a scroll reaches it, as on a loaded machine: from one wheel call on, nothing asked of the
// page is passed to WebKit for a while, and then everything is, in the order it was asked.

const SOURCE = `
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

/** The environment for a page that is busy for `ms` from the wheel call `wheel` on, the first being 1. */
export function slowPage(options: { readonly wheel: number; readonly ms: number }): Record<string, string> {
  return {
    DYLD_INSERT_LIBRARIES: stubLibrary(SOURCE, ['WebKit', 'AppKit']),
    TMDR_TEST_SLOW_WHEEL: String(options.wheel),
    TMDR_TEST_SLOW_MS: String(options.ms),
  };
}
