// Probe: after a scroll (JS or wheel event), when does a snapshot show the new position? Does public mouseMoved: hover work
// when the window claims to be visible? mode 0 = always-key only, 1 = also claims visible.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/message.h>
static int claimVisible=0;
@interface KeyWin : NSWindow @end
@implementation KeyWin
- (BOOL)isKeyWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
- (BOOL)isVisible { return claimVisible ? YES : [super isVisible]; }
- (NSWindowOcclusionState)occlusionState { return claimVisible ? NSWindowOcclusionStateVisible : [super occlusionState]; }
@end
static double now(void){ return CACurrentMediaTime()*1000; }
static void spin(double s){ NSDate *e=[NSDate dateWithTimeIntervalSinceNow:s]; while([e timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.0003]]; }
static WKWebView *page; static KeyWin *pw; static double lastScrollMsg=0; static NSString *lastScrollBody=@"";
@interface H : NSObject <WKScriptMessageHandler> @end
@implementation H
- (void)userContentController:(WKUserContentController *)u didReceiveScriptMessage:(WKScriptMessage *)m { lastScrollMsg=now(); lastScrollBody=[m.body description]; }
@end
static NSString *call(NSString *body){ __block id r=nil; __block BOOL d=NO;
  [page callAsyncJavaScript:body arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id x, NSError *e){ r = x ?: (e ? e.localizedDescription : @"(null)"); d=YES; }];
  double end=now()+3000; while(!d && now()<end) spin(0.0003); return d ? [r description] : @"TIMEOUT"; }
// returns the document y shown at view y=10 pt, read from the band colour (band i of 50 px has red = i)
static int snapBand(double *ms){ WKSnapshotConfiguration *c=[WKSnapshotConfiguration new]; c.afterScreenUpdates=YES; c.rect=NSMakeRect(0,0,40,20); __block BOOL d=NO; __block NSImage *img=nil; double t0=now();
  [page takeSnapshotWithConfiguration:c completionHandler:^(NSImage *i, NSError *e){ img=i; d=YES; }]; double end=now()+3000; while(!d && now()<end) spin(0.0002);
  if (ms) *ms=now()-t0; if (!img) return -1; CGImageRef cg=[img CGImageForProposedRect:NULL context:nil hints:nil]; size_t w=CGImageGetWidth(cg), h=CGImageGetHeight(cg); uint8_t *b=calloc(w*h,4);
  CGColorSpaceRef cs=CGColorSpaceCreateDeviceRGB(); CGContextRef ctx=CGBitmapContextCreate(b,w,h,8,w*4,cs,(CGBitmapInfo)kCGImageAlphaPremultipliedLast); CGColorSpaceRelease(cs); CGContextDrawImage(ctx, CGRectMake(0,0,w,h), cg); CGContextRelease(ctx);
  int red=b[(h/2)*w*4 + (w/2)*4]; free(b); return red; }
static void mouseMove(CGFloat x, CGFloat y, BOOL spi){ NSEvent *e=[NSEvent mouseEventWithType:NSEventTypeMouseMoved location:NSMakePoint(x, 800-y) modifierFlags:0 timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:pw.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0];
  if (spi) ((void(*)(id,SEL,id))objc_msgSend)(page, NSSelectorFromString(@"_simulateMouseMove:"), e); else [page mouseMoved:e]; }
int main(int argc, char **argv){ @autoreleasepool {
  claimVisible = argc>1 ? atoi(argv[1]) : 0;
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; [NSApp finishLaunching];
  WKWebViewConfiguration *pc=[WKWebViewConfiguration new]; pc.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  [pc.userContentController addScriptMessageHandler:[H new] name:@"s"];
  pw=[[KeyWin alloc] initWithContentRect:NSMakeRect(0,0,900,800) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO]; pw.acceptsMouseMovedEvents=YES;
  page=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,900,800) configuration:pc]; pw.contentView=page; [pw makeFirstResponder:page];
  NSMutableString *html=[NSMutableString stringWithString:@"<!doctype html><style>body{margin:0}div{height:50px}a{position:fixed;right:0;top:300px;width:200px;height:100px;background:#888;display:block}a:hover{background:#0f0}</style>"];
  for (int i=0;i<200;i++) [html appendFormat:@"<div style='background:rgb(%d,0,0)'></div>", i];
  [html appendString:@"<a id=a href='#'>hover</a><script>addEventListener('scroll',()=>webkit.messageHandlers.s.postMessage(scrollY));window.moves=0;addEventListener('mousemove',()=>moves++)</script>"];
  [page loadHTMLString:html baseURL:[NSURL URLWithString:@"https://localhost/"]];
  while (page.isLoading) spin(0.001); spin(0.3);
  printf("mode claimVisible=%d hidden=%s\n", claimVisible, call(@"return String(document.hidden)").UTF8String);
  double ms; int band=snapBand(&ms); printf("small snapshot 40x20 pt: band %d, %.1f ms\n", band, ms);
  for (int k=0;k<3;k++){ double t0=now(); NSString *y=call(@"scrollBy(0,100); return scrollY"); double t1=now(); band=snapBand(&ms); printf("JS scrollBy: returned y=%s after %.1f ms; immediate snapshot shows band %d (expect %d) in %.1f ms; scroll msg at +%.1f ms\n", y.UTF8String, t1-t0, band, y.intValue/50, ms, lastScrollMsg>t0 ? lastScrollMsg-t0 : -1); spin(0.05); }
  for (int k=0;k<4;k++){ int before=call(@"return scrollY").intValue; CGEventRef ce=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,1,-100); NSEvent *se=[NSEvent eventWithCGEvent:ce]; CFRelease(ce);
    double t0=now(); lastScrollMsg=0; [page scrollWheel:se]; int first=snapBand(&ms); double tFirst=now()-t0; int b=first; double tOk=-1; double end=now()+400; while (now()<end) { if (b==(before+100)/50) { tOk=now()-t0; break; } b=snapBand(NULL); }
    spin(0.05); printf("wheel -100: first snapshot band %d at +%.1f ms; band %d seen at +%.1f ms; scroll msg at +%.1f ms; scrollY now %s\n", first, tFirst, (before+100)/50, tOk, lastScrollMsg>0 ? lastScrollMsg-t0 : -1, call(@"return scrollY").UTF8String); }
  mouseMove(450,450,NO); spin(0.03); mouseMove(800,350,NO); spin(0.03); mouseMove(802,351,NO); spin(0.15);
  printf("public mouseMoved: hover=%s moves=%s\n", call(@"return String(document.getElementById('a').matches(':hover'))").UTF8String, call(@"return moves").UTF8String);
  mouseMove(450,450,YES); spin(0.03); mouseMove(800,350,YES); spin(0.03); mouseMove(802,351,YES); spin(0.15);
  printf("SPI _simulateMouseMove: hover=%s moves=%s\n", call(@"return String(document.getElementById('a').matches(':hover'))").UTF8String, call(@"return moves").UTF8String);
  NSEvent *en=[NSEvent enterExitEventWithType:NSEventTypeMouseEntered location:NSMakePoint(450,400) modifierFlags:0 timestamp:0 windowNumber:pw.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:NULL];
  mouseMove(450,450,YES); spin(0.1); [page mouseEntered:en]; mouseMove(451,450,NO); spin(0.03); mouseMove(800,350,NO); spin(0.03); mouseMove(803,352,NO); spin(0.15);
  printf("public mouseEntered+mouseMoved: hover=%s moves=%s\n", call(@"return String(document.getElementById('a').matches(':hover'))").UTF8String, call(@"return moves").UTF8String);
}}
