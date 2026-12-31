import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { document, ROOT, run, start, tempDir, within } from './harness.ts';

const USAGE = `usage: terminal-markdown-render <file.md> [--split right|left|down|up] [--size <0.2-0.95>]
       terminal-markdown-render --skill

Previews a Markdown file in this terminal pane. With --split, or when stdout is
not a terminal, the preview opens in a new pane next to this one.

tmdr is a shorter name for the same command.

AI agents: run terminal-markdown-render --skill to print the usage guidelines.

Keys: q or ctrl+c quits. ctrl+o, alt+left or ctrl+[ goes back to the document or
heading a link came from, and ctrl+i, alt+right or ctrl+] goes forward again. In
the outline's filter field, q types.

The system's WebKit draws the page on Apple silicon Macs with macOS 15 or later
and on x64 Linux with WPE WebKit 2.54 or later. Chromium does everywhere else.
--renderer native or --renderer pixel (Chromium), or TMDR_RENDERER with the same
word, overrides that.
`;

const failure = (message: string) => ({ status: 1, stdout: '', stderr: `terminal-markdown-render: ${message}\n` });

test('-h prints the usage and exits 0', () => {
  expect(run(['-h'])).toEqual({ status: 0, stdout: USAGE, stderr: '' });
});

test('--can-draw answers by its exit code and prints nothing', () => {
  expect(run(['--can-draw'])).toEqual({ status: 0, stdout: '', stderr: '' });
});

test.runIf(process.platform === 'linux')('--can-draw fails without bubblewrap, and says so', () => {
  const { status, stdout, stderr } = run(['--can-draw'], ROOT, { PATH: tempDir() });

  expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
  expect(stderr).toMatch(/^terminal-markdown-render: the native renderer cannot start its sandbox\.\nInstall bubblewrap/);
});

test('a missing file is reported by its absolute path', () => {
  const dir = tempDir();

  expect(run(['missing.md'], dir)).toEqual(failure(`no such file: ${path.join(dir, 'missing.md')}`));
});

test('a directory is not a file', () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'folder'));

  expect(run(['folder'], dir)).toEqual(failure(`not a file: ${path.join(dir, 'folder')}`));
});

// The person who mistypes an option hears about it, whatever is wrong with the file. src/args.ts answers the same.
test.each([
  [['missing.md', '--split', 'sideways'], 'invalid --split sideways (right, left, down, up)'],
  [['missing.md', '--split', 'right', '--size', '2'], 'invalid --size 2 (fraction between 0.2 and 0.95)'],
  [['missing.md', '--split', 'sideways', '--size', '2'], 'invalid --split sideways (right, left, down, up)'],
])('%j is refused for the option, not for the file', (args, message) => {
  const dir = tempDir();

  expect(run(args, dir)).toEqual(failure(message));
});

test('--size without --split is refused in a terminal', async () => {
  const app = start(document('notes.md', '# Notes\n'), { args: ['--size', '0.5'] });

  expect(await within(app.exited, 5000, 'the refusal to exit')).toBe(1);
  await expect
    .poll(() => app.output().replaceAll('\r\n', '\n'), { timeout: 1000 })
    .toBe('terminal-markdown-render: --size needs --split, without it the preview takes over this pane\n');
});

test('--skill prints the agent guidelines as they are', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'terminal-markdown-render', 'SKILL.md'), 'utf8');

  expect(run(['--skill'])).toEqual({ status: 0, stdout: skill, stderr: '' });
});
