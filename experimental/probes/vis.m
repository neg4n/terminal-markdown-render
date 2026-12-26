// Probe: page visibility, rAF, transitions and public mouseMoved: in a never-shown WKWebView,
// with (mode 1) and without (mode 0) an NSWindow subclass that claims to be visible and unoccluded.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
static int g_mode;
@interface KeyWin : NSWindow @end
@implementation KeyWin
- (BOOL)isKeyWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
- (BOOL)isVisible { return g_mode >= 1 ? YES : [super isVisible]; }
- (NSWindowOcclusionState)occlusionState { return g_mode >= 1 ? NSWindowOcclusionStateVisible : [super occlusionState]; }
@end
static WKWebView *v; static NSWindow *w;
static void spin(double s){ NSDate *e=[NSDate dateWithTimeIntervalSinceNow:s]; while([e timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.005]]; }
static NSString *js(NSString *src){ __block id r=nil; __block BOOL d=NO; [v evaluateJavaScript:src completionHandler:^(id x, NSError *e){ r = x ?: e.localizedDescription; d=YES; }]; while(!d) spin(0.002); return [r description]; }
static NSEvent *mv(CGFloat x, CGFloat y){ return [NSEvent mouseEventWithType:NSEventTypeMouseMoved location:NSMakePoint(x, w.contentView.bounds.size.height - y) modifierFlags:0 timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:w.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0]; }
int main(int argc, char **argv){ @autoreleasepool {
  g_mode = argc>1 ? atoi(argv[1]) : 0;
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; [NSApp finishLaunching];
  WKWebViewConfiguration *c=[WKWebViewConfiguration new]; c.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  w=[[KeyWin alloc] initWithContentRect:NSMakeRect(0,0,600,400) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  v=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,600,400) configuration:c]; w.contentView=v;
  w.acceptsMouseMovedEvents=YES; [w makeFirstResponder:v];
  if (g_mode >= 1) {
    [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidChangeOcclusionStateNotification object:w];
    [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidBecomeKeyNotification object:w];
  }
  NSString *html=@"<style>a{color:blue} a:hover{color:red} body{height:4000px;margin:0} #b{opacity:1;transition:opacity .2s linear} #b.off{opacity:0}</style><a id=a href='#x' style='position:absolute;left:10px;top:10px;font-size:40px'>LINK</a><div id=b>box</div><script>window.n=0;window.raf=0;document.addEventListener('mousemove',e=>n++);(function f(){raf++;requestAnimationFrame(f)})();window.tick=0;setInterval(()=>tick++,10);</script>";
  [v loadHTMLString:html baseURL:[NSURL URLWithString:@"https://localhost/"]];
  spin(0.6);
  printf("mode=%d visibility=%s hasFocus=%s\n", g_mode, [js(@"document.visibilityState") UTF8String], [js(@"document.hasFocus()") UTF8String]);
  NSString *r0=js(@"raf+':'+tick"); spin(0.5); NSString *r1=js(@"raf+':'+tick");
  printf("  raf:timers over 500 ms: %s -> %s\n", [r0 UTF8String], [r1 UTF8String]);
  js(@"b.classList.add('off')"); spin(0.1); NSString *mid=js(@"getComputedStyle(b).opacity"); spin(0.3);
  printf("  transition opacity at 100 ms=%s at 400 ms=%s\n", [mid UTF8String], [js(@"getComputedStyle(b).opacity") UTF8String]);
  [v mouseMoved:mv(300,300)]; spin(0.05); [v mouseMoved:mv(30,30)]; spin(0.05); [v mouseMoved:mv(32,31)]; spin(0.2);
  printf("  public mouseMoved: hover color=%s moves=%s\n", [js(@"getComputedStyle(a).color") UTF8String], [js(@"n") UTF8String]);
  SEL sel=NSSelectorFromString(@"_simulateMouseMove:");
  if ([v respondsToSelector:sel]) { ((void(*)(id,SEL,id))objc_msgSend)(v, sel, mv(300,300)); spin(0.05); ((void(*)(id,SEL,id))objc_msgSend)(v, sel, mv(30,30)); spin(0.2);
    printf("  SPI _simulateMouseMove: hover color=%s moves=%s\n", [js(@"getComputedStyle(a).color") UTF8String], [js(@"n") UTF8String]); }
}}
