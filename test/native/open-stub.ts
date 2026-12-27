import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { tempDir } from './harness.ts';

// The binary has no setting that keeps it from opening a browser, so the test loads a library into it that takes
// the place of -[NSWorkspace openURL:] and writes each URL to a file instead.

const SOURCE = `
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <stdlib.h>

static void note(NSString *line) {
    const char *file = getenv("TMDR_TEST_OPENED");
    FILE *out = file ? fopen(file, "a") : NULL;
    if (!out) return;
    fprintf(out, "%s\\n", line.UTF8String);
    fclose(out);
}

static BOOL record(id self, SEL cmd, NSURL *url) {
    note([@"open " stringByAppendingString:url.absoluteString]);
    return YES;
}

__attribute__((constructor)) static void install(void) {
    @autoreleasepool {
        NSWorkspace *workspace = [NSWorkspace sharedWorkspace];
        Method method = class_getInstanceMethod(object_getClass(workspace), @selector(openURL:));
        if (method) method_setImplementation(method, (IMP)record);
        if ([workspace methodForSelector:@selector(openURL:)] == (IMP)record)
            note([NSString stringWithFormat:@"stubbed %d %s", getpid(), getprogname()]);
    }
}
`;

export interface OpenStub {
  /** The environment that loads the stub into the binary. */
  readonly env: Readonly<Record<string, string>>;
  /**
   * Whether the process has the stub in place as tmdr. Nothing may click an external link before this is true. The name
   * matters: node-pty's helper has the stub under the same process id, and a system program such as /bin/sh started
   * next drops it, so that tmdr would open the real browser.
   */
  covers(pid: number): boolean;
  /** The URLs asked to be opened, in order. */
  opened(): string[];
}

export function openStub(): OpenStub {
  const dir = tempDir();
  const source = path.join(dir, 'stub.m');
  const library = path.join(dir, 'stub.dylib');
  const log = path.join(dir, 'opened');
  fs.writeFileSync(source, SOURCE);
  const built = spawnSync('clang', ['-dynamiclib', '-fobjc-arc', '-framework', 'AppKit', '-o', library, source], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (built.status !== 0) throw new Error(`could not build the stub for opening URLs: ${built.error?.message ?? built.stderr}`);
  const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : []);
  return {
    env: { DYLD_INSERT_LIBRARIES: library, TMDR_TEST_OPENED: log },
    covers: (pid) => lines().includes(`stubbed ${pid} tmdr`),
    opened: () => lines().flatMap((line) => (line.startsWith('open ') ? [line.slice('open '.length)] : [])),
  };
}
