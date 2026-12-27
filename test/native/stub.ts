import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { tempDir } from './harness.ts';

/** Builds a library to load into the binary with DYLD_INSERT_LIBRARIES, in a directory of the test's own. */
export function stubLibrary(source: string, frameworks: readonly string[]): string {
  const dir = tempDir();
  const file = path.join(dir, 'stub.m');
  const library = path.join(dir, 'stub.dylib');
  fs.writeFileSync(file, source);
  const built = spawnSync('clang', ['-dynamiclib', '-fobjc-arc', ...frameworks.flatMap((name) => ['-framework', name]), '-o', library, file], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (built.status !== 0) throw new Error(`could not build a stub library: ${built.error?.message ?? built.stderr}`);
  return library;
}
