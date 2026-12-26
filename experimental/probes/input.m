// Probe: do synthesized NSEvents reach a never-shown offscreen WKWebView? hover, click, wheel, typing.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
@interface KeyWin : NSWindow @end
@implementation KeyWin
- (BOOL)isKeyWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
@end
static WKWebView *v; static NSWindow *w;
static void spin(double s){ NSDate *e=[NSDate dateWithTimeIntervalSinceNow:s]; while([e timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.005]]; }
static NSString *js(NSString *src){ __block id r=nil; __block BOOL d=NO; [v evaluateJavaScript:src completionHandler:^(id x, NSError *e){ r = x ?: e.localizedDescription; d=YES; }]; while(!d) spin(0.005); return [r description]; }
static NSPoint flip(CGFloat x, CGFloat y){ return NSMakePoint(x, w.contentView.bounds.size.height - y); }
static void mouse(NSEventType t, CGFloat x, CGFloat y, NSInteger clicks){ NSEvent *e=[NSEvent mouseEventWithType:t location:flip(x,y) modifierFlags:0 timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:w.windowNumber context:nil eventNumber:0 clickCount:clicks pressure:t==NSEventTypeLeftMouseDown?1:0]; 
  if (t==NSEventTypeMouseMoved) { SEL sel=NSSelectorFromString(@"_simulateMouseMove:"); if ([v respondsToSelector:sel]) { ((void(*)(id,SEL,id))objc_msgSend)(v, sel, e); } else printf("no _simulateMouseMove\n"); } else if (t==NSEventTypeLeftMouseDown) [v mouseDown:e]; else [v mouseUp:e]; }
int main(int argc, char **argv){ @autoreleasepool {
  int mode = argc>1 ? atoi(argv[1]) : 1;
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; [NSApp finishLaunching];
  WKWebViewConfiguration *c=[WKWebViewConfiguration new]; c.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  w=[[KeyWin alloc] initWithContentRect:NSMakeRect(0,0,600,400) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  v=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,600,400) configuration:c]; w.contentView=v;
  if (mode==2) { [w setFrameOrigin:NSMakePoint(-30000,-30000)]; [w orderBack:nil]; }
  w.acceptsMouseMovedEvents=YES; [w makeFirstResponder:v];
  NSString *html=@"<style>a{color:blue} a:hover{color:red} body{height:4000px;margin:0}</style><a id=a href='#x' style='position:absolute;left:10px;top:10px;font-size:40px'>LINK</a><input id=i style='position:absolute;left:10px;top:100px'><script>window.log=[];document.addEventListener('click',e=>log.push('click:'+e.target.id));document.addEventListener('mousemove',e=>log.push('move'));document.addEventListener('keydown',e=>log.push('key:'+e.key));</script>";
  [v loadHTMLString:html baseURL:[NSURL URLWithString:@"https://localhost/"]];
  spin(0.6);
  printf("mode=%d window visible=%d key=%d\n", mode, w.isVisible, w.isKeyWindow);
  mouse(NSEventTypeMouseMoved, 300, 300, 0); spin(0.05); mouse(NSEventTypeMouseMoved, 30, 30, 0); spin(0.05); mouse(NSEventTypeMouseMoved, 32, 31, 0); spin(0.2);
  printf("hover color: %s\n", [js(@"getComputedStyle(a).color") UTF8String]);
  mouse(NSEventTypeLeftMouseDown, 30, 30, 1); mouse(NSEventTypeLeftMouseUp, 30, 30, 1); spin(0.1);
  printf("after click hash=%s log=%s\n", [js(@"location.hash") UTF8String], [js(@"JSON.stringify(log.filter(x=>x!='move').concat(['moves:'+log.filter(x=>x=='move').length]))") UTF8String]);
  CGEventRef ce = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, -120);
  NSEvent *se=[NSEvent eventWithCGEvent:ce]; CFRelease(ce);
  [v scrollWheel:se]; spin(0.3);
  printf("after wheel scrollY=%s\n", [js(@"scrollY") UTF8String]);
  js(@"scrollTo(0,0)"); spin(0.1); mouse(NSEventTypeLeftMouseDown, 20, 110, 1); mouse(NSEventTypeLeftMouseUp, 20, 110, 1); spin(0.1);
  printf("focus=%s\n", [js(@"document.activeElement && document.activeElement.id") UTF8String]);
  for (NSString *ch in @[@"h", @"i"]) {
    NSEvent *kd=[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:w.windowNumber context:nil characters:ch charactersIgnoringModifiers:ch isARepeat:NO keyCode:4];
    NSEvent *ku=[NSEvent keyEventWithType:NSEventTypeKeyUp location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:w.windowNumber context:nil characters:ch charactersIgnoringModifiers:ch isARepeat:NO keyCode:4];
    [v keyDown:kd]; [v keyUp:ku]; }
  spin(0.2);
  printf("input value=%s keys=%s\n", [js(@"i.value") UTF8String], [js(@"JSON.stringify(log.filter(x=>x.startsWith('key')))") UTF8String]);
}}
