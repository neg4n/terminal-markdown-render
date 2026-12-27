import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { tempDir } from './harness.ts';

/** The source of a library to load into the binary: Objective-C for macOS and C for Linux. */
export interface StubSource {
  readonly macos: string;
  readonly linux: string;
}

/** Builds the library in a directory of the test's own, and answers the environment that loads it into the binary. */
export function stubLibrary(source: StubSource): Record<string, string> {
  const dir = tempDir();
  const mac = process.platform === 'darwin';
  const file = path.join(dir, mac ? 'stub.m' : 'stub.c');
  const library = path.join(dir, mac ? 'stub.dylib' : 'stub.so');
  fs.writeFileSync(file, mac ? source.macos : source.linux);
  const flags = mac ? ['-dynamiclib', '-fobjc-arc', '-framework', 'WebKit', '-framework', 'AppKit'] : ['-shared', '-fPIC', ...webkitFlags()];
  const built = spawnSync('clang', [...flags, '-o', library, file], { encoding: 'utf8', timeout: 20_000 });
  if (built.status !== 0) throw new Error(`could not build a stub library: ${built.error?.message ?? built.stderr}`);
  return { [mac ? 'DYLD_INSERT_LIBRARIES' : 'LD_PRELOAD']: library };
}

function webkitFlags(): string[] {
  return spawnSync('pkg-config', ['--cflags', 'wpe-webkit-2.0'], { encoding: 'utf8' }).stdout.trim().split(' ');
}
