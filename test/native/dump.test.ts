import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { expect, test } from 'vitest';

import { ROOT, run, tempDir } from './harness.ts';

// The engine in WebKit renders the same page as Node does.

function node(file: string) {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dump-html-node.mjs'), file], {
    cwd: ROOT,
    timeout: 20_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout.toString('utf8') };
}

// Where two pages first differ, rather than a diff of hundreds of kilobytes.
function difference(actual: string, expected: string): string | null {
  if (actual === expected) return null;
  let at = 0;
  while (actual[at] === expected[at]) at++;
  const around = (text: string) => JSON.stringify(text.slice(Math.max(0, at - 60), at + 60));
  return `at ${at}: ${actual.length} characters ${around(actual)}, Node has ${expected.length} ${around(expected)}`;
}

function compare(file: string): void {
  const expected = node(file);
  const actual = run(['--dump-html', file]);

  expect({ status: actual.status, difference: difference(actual.stdout, expected.stdout) }, actual.stderr).toEqual({
    status: expected.status,
    difference: null,
  });
}

test.each(['README.md', 'CHANGELOG.md', 'docs/performance.md', 'test/e2e/documents/kitchen-sink.md'])(
  '--dump-html %s prints what Node prints',
  (name) => compare(path.join(ROOT, name)),
);

test('--dump-html of a missing file prints and exits as Node does', () => {
  compare(path.join(tempDir(), 'missing.md'));
});
