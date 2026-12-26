// Probe for candidate 2: the bridge between a hidden engine WKWebView and the host, and the page view's events.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
@interface KeyWin : NSWindow @end
@implementation KeyWin
- (BOOL)isKeyWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
@end
static double now(void){ return CACurrentMediaTime()*1000; }
static void spin(double s){ NSDate *e=[NSDate dateWithTimeIntervalSinceNow:s]; while([e timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.0005]]; }
static id call(WKWebView *v, NSString *body, WKContentWorld *world){ __block id r=nil; __block BOOL d=NO;
  [v callAsyncJavaScript:body arguments:nil inFrame:nil inContentWorld:world completionHandler:^(id x, NSError *e){ r = x ?: (e ? e.localizedDescription : @"(null)"); d=YES; }];
  double end=now()+20000; while(!d && now()<end) spin(0.0005); return d ? r : @"TIMEOUT"; }

static int prompts=0, replies=0, served=0; static NSMutableArray *log_;
@interface Host : NSObject <WKUIDelegate, WKScriptMessageHandlerWithReply, WKScriptMessageHandler, WKURLSchemeHandler, WKNavigationDelegate>
@end
@implementation Host
- (void)webView:(WKWebView *)w runJavaScriptTextInputPanelWithPrompt:(NSString *)p defaultText:(NSString *)t initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(NSString *))done { prompts++; done([p stringByAppendingString:@"!"]); }
- (void)userContentController:(WKUserContentController *)u didReceiveScriptMessage:(WKScriptMessage *)m replyHandler:(void (^)(id, NSString *))reply { replies++; reply(m.body, nil); }
- (void)userContentController:(WKUserContentController *)u didReceiveScriptMessage:(WKScriptMessage *)m { [log_ addObject:[NSString stringWithFormat:@"%.1f msg:%@", now(), m.body]]; }
- (void)webView:(WKWebView *)w startURLSchemeTask:(id<WKURLSchemeTask>)task { served++;
  NSString *path = task.request.URL.path; [log_ addObject:[NSString stringWithFormat:@"%.1f serve:%@", now(), path]];
  NSString *html = [NSString stringWithFormat:@"<!doctype html><html><head><meta charset=utf-8><title>%@</title><style>body{margin:0;height:6000px}h1{margin:0}</style></head><body><h1 id=top>%@</h1><a id=l href='/b.md'>to b</a> <a id=f href='#sec'>frag</a><h2 id=sec style='position:absolute;top:3000px'>sec</h2><script>window.pageScriptRan=1</script></body></html>", path, path];
  NSData *d=[html dataUsingEncoding:NSUTF8StringEncoding];
  NSHTTPURLResponse *r=[[NSHTTPURLResponse alloc] initWithURL:task.request.URL statusCode:200 HTTPVersion:@"HTTP/1.1" headerFields:@{@"Content-Type":@"text/html; charset=utf-8", @"Content-Security-Policy":@"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'", @"Cache-Control":@"no-store", @"Content-Length":[@(d.length) stringValue]}];
  [task didReceiveResponse:r]; [task didReceiveData:d]; [task didFinish]; }
- (void)webView:(WKWebView *)w stopURLSchemeTask:(id<WKURLSchemeTask>)task {}
- (void)webView:(WKWebView *)w didCommitNavigation:(WKNavigation *)n { [log_ addObject:[NSString stringWithFormat:@"%.1f commit:%@", now(), w.URL.absoluteString]]; }
- (void)webView:(WKWebView *)w didFinishNavigation:(WKNavigation *)n { [log_ addObject:[NSString stringWithFormat:@"%.1f finish:%@", now(), w.URL.absoluteString]]; }
- (void)webView:(WKWebView *)w decidePolicyForNavigationAction:(WKNavigationAction *)a decisionHandler:(void (^)(WKNavigationActionPolicy))h { [log_ addObject:[NSString stringWithFormat:@"%.1f policy:%@ type=%ld", now(), a.request.URL.absoluteString, (long)a.navigationType]]; h(WKNavigationActionPolicyAllow); }
- (void)observeValueForKeyPath:(NSString *)k ofObject:(id)o change:(NSDictionary *)c context:(void *)x { [log_ addObject:[NSString stringWithFormat:@"%.1f kvo:%@", now(), ((WKWebView *)o).URL.absoluteString]]; }
@end
static void dump(const char *title){ printf("-- %s\n", title); for (NSString *s in log_) printf("   %s\n", s.UTF8String); [log_ removeAllObjects]; }

int main(int argc, char **argv){ @autoreleasepool {
  int idle = argc>1 ? atoi(argv[1]) : 12;
  log_=[NSMutableArray new];
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; [NSApp finishLaunching];
  Host *host=[Host new];
  // ---------- engine view: hidden, plain NSWindow never shown
  WKWebViewConfiguration *ec=[WKWebViewConfiguration new]; ec.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  [ec.userContentController addScriptMessageHandlerWithReply:host contentWorld:WKContentWorld.pageWorld name:@"call"];
  NSWindow *ew=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,100,100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  WKWebView *engine=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,100,100) configuration:ec]; ew.contentView=engine; engine.UIDelegate=host;
  double t0=now();
  [engine loadHTMLString:@"<!doctype html><title>engine</title><script>window.ready=1</script>" baseURL:[NSURL URLWithString:@"https://engine.invalid/"]];
  while (engine.isLoading) spin(0.001);
  printf("engine load %.1f ms; secure=%s gpu=%s\n", now()-t0, [[call(engine,@"return String(isSecureContext)",WKContentWorld.pageWorld) description] UTF8String], [[call(engine,@"return String(!!navigator.gpu)",WKContentWorld.pageWorld) description] UTF8String]);
  id r=call(engine,@"const t=performance.now(); let s=''; for(let i=0;i<1000;i++) s=prompt('x'+i); return [s, performance.now()-t]",WKContentWorld.pageWorld);
  printf("prompt() sync bridge x1000: %s (host saw %d)\n", [[r description] stringByReplacingOccurrencesOfString:@"\n" withString:@" "].UTF8String, prompts);
  r=call(engine,@"const big='y'.repeat(1<<20); const t=performance.now(); const s=prompt(big); return [s.length, performance.now()-t]",WKContentWorld.pageWorld);
  printf("prompt() 1 MiB round trip: %s\n", [[r description] stringByReplacingOccurrencesOfString:@"\n" withString:@" "].UTF8String);
  r=call(engine,@"const t=performance.now(); let s; for(let i=0;i<1000;i++) s=await webkit.messageHandlers.call.postMessage('m'+i); return [s, performance.now()-t]",WKContentWorld.pageWorld);
  printf("postMessage with reply x1000: %s (host saw %d)\n", [[r description] stringByReplacingOccurrencesOfString:@"\n" withString:@" "].UTF8String, replies);
  r=call(engine,@"const big='y'.repeat(1<<20); const t=performance.now(); const s=await webkit.messageHandlers.call.postMessage(big); return [s.length, performance.now()-t]",WKContentWorld.pageWorld);
  printf("postMessage 1 MiB round trip: %s\n", [[r description] stringByReplacingOccurrencesOfString:@"\n" withString:@" "].UTF8String);
  t0=now(); for (int i=0;i<1000;i++) call(engine,@"return 1",WKContentWorld.pageWorld);
  printf("host->engine callAsyncJavaScript x1000: %.1f ms\n", now()-t0);
  NSString *timers=@"const out=[]; for(let i=0;i<8;i++){ const t=performance.now(); await new Promise(r=>setTimeout(r,5)); out.push(Math.round((performance.now()-t)*10)/10);} return out.join(' ')+' hidden='+document.hidden+' vis='+document.visibilityState";
  printf("engine setTimeout(5) at start: %s\n", [[call(engine,timers,WKContentWorld.pageWorld) description] UTF8String]);

  // ---------- page view: md:// scheme, CSP script-src none, isolated world user script
  WKWebViewConfiguration *pc=[WKWebViewConfiguration new]; pc.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  [pc setURLSchemeHandler:host forURLScheme:@"md"];
  WKContentWorld *iso=[WKContentWorld worldWithName:@"tmdr"];
  [pc.userContentController addScriptMessageHandler:host contentWorld:iso name:@"page"];
  NSString *us=@"const post=(m)=>webkit.messageHandlers.page.postMessage(m); post('domready '+location.href+' pageScript='+window.pageScriptRan); addEventListener('pageshow',e=>post('pageshow persisted='+e.persisted)); document.addEventListener('scroll',()=>post('scroll '+scrollY),{capture:true,passive:true}); addEventListener('hashchange',()=>post('hashchange '+location.hash));";
  [pc.userContentController addUserScript:[[WKUserScript alloc] initWithSource:us injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES inContentWorld:iso]];
  KeyWin *pw=[[KeyWin alloc] initWithContentRect:NSMakeRect(0,0,900,800) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  WKWebView *page=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,900,800) configuration:pc]; pw.contentView=page; page.navigationDelegate=host; [pw makeFirstResponder:page];
  [page addObserver:host forKeyPath:@"URL" options:0 context:NULL];
  t0=now(); [log_ addObject:[NSString stringWithFormat:@"%.1f load", t0]];
  [page loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"md://local/a.md"]]];
  spin(0.5); dump("load md://local/a.md");
  printf("page world pageScriptRan=%s (CSP should block)\n", [[call(page,@"return String(window.pageScriptRan)",WKContentWorld.pageWorld) description] UTF8String]);
  // wheel -> scroll message latency
  for (int i=0;i<3;i++){ CGEventRef ce=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,1,-40); NSEvent *se=[NSEvent eventWithCGEvent:ce]; CFRelease(ce);
    [log_ addObject:[NSString stringWithFormat:@"%.1f wheel", now()]]; [page scrollWheel:se]; spin(0.12); }
  dump("wheel x3 (-40 px each)");
  // JS scroll in the isolated world -> scroll message latency
  for (int i=0;i<3;i++){ [log_ addObject:[NSString stringWithFormat:@"%.1f js-scroll", now()]]; id y=call(page,@"scrollBy(0,40); return scrollY",iso); [log_ addObject:[NSString stringWithFormat:@"%.1f js-scroll returned %@", now(), y]]; spin(0.05); }
  dump("scrollBy x3 through callAsyncJavaScript");
  // fragment navigation
  [log_ addObject:[NSString stringWithFormat:@"%.1f frag", now()]]; call(page,@"document.getElementById('f').click(); return 1",iso); spin(0.3);
  dump("fragment link click()"); printf("history: %lu back items, url=%s\n", (unsigned long)page.backForwardList.backList.count, page.URL.absoluteString.UTF8String);
  // navigate to b then back
  call(page,@"document.getElementById('l').click(); return 1",iso); spin(0.4); dump("link to b.md");
  served=0; [log_ addObject:[NSString stringWithFormat:@"%.1f goBack", now()]]; [page goBack]; spin(0.5); dump("goBack");
  printf("scheme handler calls during goBack: %d; back=%lu fwd=%lu; scrollY=%s\n", served, (unsigned long)page.backForwardList.backList.count, (unsigned long)page.backForwardList.forwardList.count, [[call(page,@"return scrollY",iso) description] UTF8String]);
  served=0; [log_ addObject:[NSString stringWithFormat:@"%.1f goToItem(first)", now()]]; [page goToBackForwardListItem:page.backForwardList.backList.firstObject]; spin(0.5); dump("goToBackForwardListItem a.md");
  printf("scheme handler calls: %d\n", served);
  served=0; [page reload]; spin(0.4); dump("reload"); printf("scheme handler calls during reload: %d\n", served);
  // idle then timers again
  printf("idling %d s ...\n", idle); spin(idle);
  printf("engine setTimeout(5) after idle: %s\n", [[call(engine,timers,WKContentWorld.pageWorld) description] UTF8String]);
  t0=now(); r=call(page,@"const t=performance.now(); await new Promise(r=>setTimeout(r,5)); const a=performance.now()-t; const t2=performance.now(); await new Promise(r=>requestAnimationFrame(r)); return 'timeout5='+a.toFixed(1)+' raf='+(performance.now()-t2).toFixed(1)+' hidden='+document.hidden",iso);
  printf("page timers after idle: %s\n", [[r description] UTF8String]);
  t0=now(); for (int i=0;i<200;i++) call(engine,@"return 1",WKContentWorld.pageWorld); printf("host->engine x200 after idle: %.1f ms\n", now()-t0);
}}
