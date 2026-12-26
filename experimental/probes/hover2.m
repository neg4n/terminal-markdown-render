// Probe: public alternatives to -[WKWebView _simulateMouseMove:] for :hover in a never-shown, "claims visible" window.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
@interface KeyWin : NSWindow @end
@implementation KeyWin
- (BOOL)isKeyWindow { return YES; }
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)isMainWindow { return YES; }
- (BOOL)isVisible { return YES; }
- (NSWindowOcclusionState)occlusionState { return NSWindowOcclusionStateVisible; }
@end
static WKWebView *v; static NSWindow *w;
static void spin(double s){ NSDate *e=[NSDate dateWithTimeIntervalSinceNow:s]; while([e timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.005]]; }
static NSString *js(NSString *src){ __block id r=nil; __block BOOL d=NO; [v evaluateJavaScript:src completionHandler:^(id x, NSError *e){ r = x ?: e.localizedDescription; d=YES; }]; while(!d) spin(0.002); return [r description]; }
static NSEvent *ev(NSEventType t, CGFloat x, CGFloat y){ return [NSEvent mouseEventWithType:t location:NSMakePoint(x, w.contentView.bounds.size.height - y) modifierFlags:0 timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:w.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0]; }
static void report(const char *what){ spin(0.15); printf("  %-34s hover=%s moves=%s lastButtons=%s sel=%s\n", what, [js(@"getComputedStyle(a).color=='rgb(255, 0, 0)'") UTF8String], [js(@"n") UTF8String], [js(@"String(lastButtons)") UTF8String], [js(@"String(getSelection()).length") UTF8String]); }
int main(int argc, char **argv){ @autoreleasepool {
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; [NSApp finishLaunching];
  WKWebViewConfiguration *c=[WKWebViewConfiguration new]; c.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  w=[[KeyWin alloc] initWithContentRect:NSMakeRect(0,0,600,400) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  v=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,600,400) configuration:c]; w.contentView=v;
  w.acceptsMouseMovedEvents=YES; [w makeFirstResponder:v];
  [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidChangeOcclusionStateNotification object:w];
  NSString *html=@"<style>a{color:blue} a:hover{color:red} body{height:4000px;margin:0}</style><a id=a href='#x' style='position:absolute;left:10px;top:10px;font-size:40px'>LINK</a><p style='margin-top:150px'>some text to select here and more text</p><script>window.n=0;window.lastButtons=-1;document.addEventListener('mousemove',e=>{n++;lastButtons=e.buttons});</script>";
  [v loadHTMLString:html baseURL:[NSURL URLWithString:@"https://localhost/"]];
  spin(0.6);
  // A: mouseEntered then mouseMoved
  NSEvent *enter=[NSEvent enterExitEventWithType:NSEventTypeMouseEntered location:NSMakePoint(30, 370) modifierFlags:0 timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:w.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:NULL];
  [v mouseEntered:enter]; [v mouseMoved:ev(NSEventTypeMouseMoved,30,30)]; report("A mouseEntered+mouseMoved");
  [v mouseMoved:ev(NSEventTypeMouseMoved,300,300)]; spin(0.05);
  // B: NSApp sendEvent / window sendEvent
  [w sendEvent:ev(NSEventTypeMouseMoved,30,30)]; report("B window sendEvent(mouseMoved)");
  [w sendEvent:ev(NSEventTypeMouseMoved,300,300)]; spin(0.05);
  // C: otherMouseDragged (button 2 held)
  [v otherMouseDragged:ev(NSEventTypeOtherMouseDragged,30,30)]; report("C otherMouseDragged");
  [v otherMouseDragged:ev(NSEventTypeOtherMouseDragged,300,300)]; report("C' otherMouseDragged away");
  // D: mouseDragged (left held, no prior mouseDown)
  [v mouseDragged:ev(NSEventTypeLeftMouseDragged,30,30)]; report("D mouseDragged");
  [v mouseDragged:ev(NSEventTypeLeftMouseDragged,200,160)]; report("D' mouseDragged over text");
  [v mouseDragged:ev(NSEventTypeLeftMouseDragged,300,300)]; report("D'' mouseDragged away");
}}
