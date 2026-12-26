#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
static void spin(double s){ NSDate *e=[NSDate dateWithTimeIntervalSinceNow:s]; while([e timeIntervalSinceNow]>0) [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.001]]; }
static WKWebView *v;
static void snap(NSRect r, const char *label, const char *png){
  WKSnapshotConfiguration *c=[WKSnapshotConfiguration new]; c.rect=r; c.afterScreenUpdates=YES;
  __block NSImage *img=nil; __block BOOL d=NO; double t0=CACurrentMediaTime();
  [v takeSnapshotWithConfiguration:c completionHandler:^(NSImage *i, NSError *e){ img=i; d=YES; if(e) printf("err %s\n",[e.description UTF8String]); }];
  while(!d) spin(0.0005);
  double ms=(CACurrentMediaTime()-t0)*1000;
  CGImageRef cg=[img CGImageForProposedRect:NULL context:nil hints:nil];
  printf("%-28s %6.2f ms  %zux%zu px\n", label, ms, CGImageGetWidth(cg), CGImageGetHeight(cg));
  if (png) { NSBitmapImageRep *rep=[[NSBitmapImageRep alloc] initWithCGImage:cg]; [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:@(png) atomically:YES]; }
}
int main(int argc, char **argv){ @autoreleasepool {
  NSString *dir=@(argv[1]); CGFloat H=atof(argv[2]);
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
  WKWebViewConfiguration *c=[WKWebViewConfiguration new]; c.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
  NSWindow *w=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,900,H) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  v=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,900,H) configuration:c]; w.contentView=v;
  [v loadFileURL:[NSURL fileURLWithPath:[dir stringByAppendingPathComponent:@"page.html"]] allowingReadAccessToURL:[NSURL fileURLWithPath:dir]];
  while (v.isLoading) spin(0.005); spin(0.3);
  printf("view height %.0f pt\n", H);
  snap(NSMakeRect(0,0,900,960), "top viewport 900x960 pt", NULL);
  snap(NSMakeRect(0,0,900,960), "top viewport again", NULL);
  snap(NSMakeRect(0,4000,900,960), "rect at y=4000", [[dir stringByAppendingPathComponent:@"snap-4000.png"] UTF8String]);
  snap(NSMakeRect(0,4000,900,40), "strip 900x40 at y=4000", NULL);
  snap(NSMakeRect(100,200,200,40), "small 200x40 rect", NULL);
}}
