// Probe: after scrollTo(y) + takeSnapshot (no rAF wait), is the frame (a) already scrolled and (b) pixel-identical to the
// previous frame shifted by dy? Also: cost of scrollTo+snapshot, of a strip snapshot, and of BGRA->RGBA copy.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#import <Accelerate/Accelerate.h>
@interface KeyWin : NSWindow @end
@implementation KeyWin
- (BOOL)isKeyWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
- (BOOL)isVisible { return YES; }
- (NSWindowOcclusionState)occlusionState { return NSWindowOcclusionStateVisible; }
@end
static WKWebView *v; static NSWindow *w;
static void spin(double s){ NSDate *e=[NSDate dateWithTimeIntervalSinceNow:s]; while([e timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.0005]]; }
static size_t W, H;
static double conv_ms;
static uint8_t *grab(NSRect r, double *ms){
  WKSnapshotConfiguration *c=[WKSnapshotConfiguration new]; if (r.size.width>0) c.rect=r; c.afterScreenUpdates=YES;
  __block NSImage *img=nil; __block BOOL d=NO; double t0=CACurrentMediaTime();
  [v takeSnapshotWithConfiguration:c completionHandler:^(NSImage *i, NSError *e){ img=i; d=YES; }];
  while(!d) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.0002]];
  double t1=CACurrentMediaTime();
  CGImageRef cg=[img CGImageForProposedRect:NULL context:nil hints:nil];
  W=CGImageGetWidth(cg); H=CGImageGetHeight(cg);
  uint8_t *px=malloc(W*H*4);
  CGColorSpaceRef cs=CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx=CGBitmapContextCreate(px,W,H,8,W*4,cs,kCGImageAlphaPremultipliedLast|kCGBitmapByteOrder32Big);
  CGContextSetBlendMode(ctx, kCGBlendModeCopy);
  CGContextDrawImage(ctx,CGRectMake(0,0,W,H),cg); CGContextRelease(ctx); CGColorSpaceRelease(cs);
  conv_ms=(CACurrentMediaTime()-t1)*1000;
  if (ms) *ms=(t1-t0)*1000;
  return px;
}
static void scrollTo(int y){ __block BOOL d=NO; [v evaluateJavaScript:[NSString stringWithFormat:@"scrollTo(0,%d);scrollY",y] completionHandler:^(id x,NSError*e){d=YES;}]; (void)d; }
int main(int argc, char **argv){ @autoreleasepool {
  NSString *page=@(argv[1]); int hdr = argc>2 ? atoi(argv[2]) : 0;
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; [NSApp finishLaunching];
  WKWebViewConfiguration *c=[WKWebViewConfiguration new]; c.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  if (hdr) { WKUserScript *us=[[WKUserScript alloc] initWithSource:@"var h=document.createElement('div');h.textContent='STICKY HEADER';h.style.cssText='position:sticky;top:0;height:40px;background:#eee;border-bottom:1px solid #999';document.body.prepend(h);" injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES]; [c.userContentController addUserScript:us]; }
  w=[[KeyWin alloc] initWithContentRect:NSMakeRect(0,0,900,828) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  v=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,900,828) configuration:c]; w.contentView=v; [w makeFirstResponder:v];
  [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidChangeOcclusionStateNotification object:w];
  [v loadFileURL:[NSURL fileURLWithPath:page] allowingReadAccessToURL:[NSURL fileURLWithPath:[page stringByDeletingLastPathComponent]]];
  while (v.isLoading) spin(0.005); spin(0.4);
  double ms; uint8_t *a=grab(NSZeroRect,&ms); printf("frame %zux%zu snapshot %.2f ms, convert %.2f ms\n", W,H,ms,conv_ms);
  int ys[] = {40, 41, 137, 500, 1000, 1003};
  int prev=0; size_t top = hdr ? 41*2 : 0;
  for (int k=0;k<6;k++){ int y=ys[k]; int dy=(y-prev)*2;
    double t0=CACurrentMediaTime(); scrollTo(y); uint8_t *b=grab(NSZeroRect,&ms); double total=(CACurrentMediaTime()-t0)*1000;
    size_t same=0, rows=H-dy-top; for (size_t r=top; r<H-dy; r++) if (!memcmp(a+(r+dy)*W*4, b+r*W*4, W*4)) same++;
    size_t unchanged=0; for (size_t r=0;r<H;r++) if (!memcmp(a+r*W*4,b+r*W*4,W*4)) unchanged++;
    double t1=CACurrentMediaTime(); volatile int x=memcmp(a,b,W*H*4); (void)x; double cmp=(CACurrentMediaTime()-t1)*1000;
    printf("scrollTo(%4d) dy=%4d px: scroll+snapshot %.2f ms (snapshot %.2f, convert %.2f); shifted rows identical %zu/%zu; rows unchanged in place %zu/%zu; full memcmp %.2f ms\n", y, dy, total, ms, conv_ms, same, rows, unchanged, H, cmp);
    free(a); a=b; prev=y; }
  // strip-only capture right after a scroll
  double t0=CACurrentMediaTime(); scrollTo(1043); uint8_t *s=grab(NSMakeRect(0,828-40,900,40),&ms); double total=(CACurrentMediaTime()-t0)*1000;
  size_t sw=W, sh=H; uint8_t *full=grab(NSZeroRect,NULL);
  size_t ok=0; for (size_t r=0;r<sh;r++) if(!memcmp(s+r*sw*4, full+(H-sh+r)*W*4, sw*4)) ok++;
  printf("strip 900x40 pt after scrollTo: %.2f ms total (snapshot %.2f); strip rows equal to full frame's bottom rows %zu/%zu\n", total, ms, ok, sh);
}}
