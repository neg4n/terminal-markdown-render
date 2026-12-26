// Probe: which web globals does a bare JSContext have?
#import <Foundation/Foundation.h>
#import <JavaScriptCore/JavaScriptCore.h>
int main(void){ @autoreleasepool {
  JSContext *c=[JSContext new];
  JSValue *v=[c evaluateScript:@"['URL','TextDecoder','TextEncoder','AbortController','EventTarget','setTimeout','queueMicrotask','console','atob','structuredClone','Promise','Intl','performance','crypto'].map(n=>n+'='+(typeof globalThis[n])).join(' ')"];
  printf("%s\n", [[v toString] UTF8String]);
}}
