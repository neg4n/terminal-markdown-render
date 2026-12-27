import fs from 'node:fs';
import path from 'node:path';

import { tempDir } from './harness.ts';
import { stubLibrary } from './stub.ts';

// The binary has no setting that keeps it from opening a browser, so the test loads a library into it that takes
// the place of -[NSWorkspace openURL:] on macOS, or of the call that starts xdg-open on Linux, and writes each URL to a
// file instead.

const MACOS = `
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

const LINUX = `
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <glib.h>

static void note(const char *what, const char *text) {
    const char *file = getenv("TMDR_TEST_OPENED");
    FILE *out = file ? fopen(file, "a") : NULL;
    if (!out) return;
    fprintf(out, "%s %s\\n", what, text);
    fclose(out);
}

gboolean g_spawn_async(const char *dir, char **argv, char **envp, GSpawnFlags flags, GSpawnChildSetupFunc setup, void *data,
                       GPid *pid, GError **error) {
    if (!strcmp(argv[0], "xdg-open")) {
        note("open", argv[1]);
        return TRUE;
    }
    __typeof__(g_spawn_async) *next = dlsym(RTLD_NEXT, "g_spawn_async");
    return next(dir, argv, envp, flags, setup, data, pid, error);
}

__attribute__((constructor)) static void install(void) {
    char line[256];
    snprintf(line, sizeof line, "%d %s", getpid(), program_invocation_short_name);
    note("stubbed", line);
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
  const library = stubLibrary({ macos: MACOS, linux: LINUX });
  const log = path.join(tempDir(), 'opened');
  const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : []);
  return {
    // tmdr opens nothing on a Linux without a desktop.
    env: { ...library, TMDR_TEST_OPENED: log, DISPLAY: ':none' },
    covers: (pid) => lines().includes(`stubbed ${pid} tmdr`),
    opened: () => lines().flatMap((line) => (line.startsWith('open ') ? [line.slice('open '.length)] : [])),
  };
}
