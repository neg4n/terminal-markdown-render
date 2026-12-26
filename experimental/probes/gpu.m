#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
int main(void){ @autoreleasepool {
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
  WKWebViewConfiguration *c=[WKWebViewConfiguration new]; c.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  for (id f in [WKPreferences performSelector:NSSelectorFromString(@"_features")]) { NSString *k=[f valueForKey:@"key"]; if ([k rangeOfString:@"GPU" options:NSCaseInsensitiveSearch].location!=NSNotFound) { fprintf(stderr,"feature %s default=%d\n",[k UTF8String], [[f valueForKey:@"defaultValue"] boolValue]); ((void(*)(id,SEL,BOOL,id))objc_msgSend)(c.preferences, NSSelectorFromString(@"_setEnabled:forFeature:"), YES, f);} }
  NSWindow *w=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,400,300) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  WKWebView *v=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,400,300) configuration:c]; w.contentView=v;
  // A file:// page (or an https base URL) is a secure context, so navigator.gpu exists; about:blank has none.
  NSString *dir=NSTemporaryDirectory(); NSString *f=[dir stringByAppendingPathComponent:@"gpu-probe.html"]; [@"<p>x</p>" writeToFile:f atomically:YES encoding:NSUTF8StringEncoding error:nil];
  [v loadFileURL:[NSURL fileURLWithPath:f] allowingReadAccessToURL:[NSURL fileURLWithPath:dir]];
  __block BOOL done=NO; __block id res=nil;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500*NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
    [v callAsyncJavaScript:@"const r={gpu:!!navigator.gpu, ua:navigator.userAgent, dpr:devicePixelRatio, mm:matchMedia('(prefers-color-scheme: dark)').matches}; if(navigator.gpu){const a=await navigator.gpu.requestAdapter(); r.adapter=!!a; if(a){const d=await a.requestDevice(); r.device=!!d; r.features=[...a.features].length}} r.worker=typeof Worker; r.offscreen=typeof OffscreenCanvas; return JSON.stringify(r)" arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id x, NSError *e){ res = x ?: e.description; done=YES; }];
  });
  NSDate *end=[NSDate dateWithTimeIntervalSinceNow:10];
  while(!done && [end timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  printf("%s\n", [[res description] UTF8String]);
}}
