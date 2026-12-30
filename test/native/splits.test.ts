import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { document, start, tempDir, within } from './harness.ts';

// `--split` against stand-ins for the terminals' command lines, which note their arguments. What is expected of them
// was seen in the real programs: kitty 0.51, tmux 3.8, WezTerm and herdr 0.9 (packages/tmdr-native/README.md, "Not done yet").

/** Runs `tmdr <file> <args>` with the shell script `body` as the program `name`; answers the calls after the listing. */
async function split(name: string, body: string, args: readonly string[], env: Record<string, string>) {
  const dir = tempDir();
  const log = path.join(dir, 'calls');
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "$*" >> '${log}'\n${body}\n`, { mode: 0o755 });
  const file = document('notes.md', '# Notes\n');
  const app = start(file, { args, env: { TERM: 'xterm', PATH: `${dir}:/usr/bin:/bin`, ...env } });
  const code = await within(app.exited, 5000, 'the command to exit');
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  return { code, output: app.output().replaceAll('\r\n', '\n'), calls: calls.map((call) => call.replace(/ -- .*/, '')) };
}

const kittyTab = (focused: number) =>
  JSON.stringify([
    {
      id: 1,
      is_active: true,
      tabs: [
        {
          id: 1,
          is_active: true,
          layout: 'splits',
          enabled_layouts: ['splits'],
          windows: [1, 2].map((id) => ({ id, is_active: id === focused })),
        },
      ],
    },
  ]);
const kitten = (focused = 1) => `case "$*" in *ls) echo '${kittyTab(focused)}';; esac`;
const KITTY = { KITTY_WINDOW_ID: '1', KITTY_LISTEN_ON: 'unix:/kitty' };

test.each([
  ['right', 'launch --location=vsplit --bias=40'],
  ['down', 'launch --location=hsplit --bias=40'],
  // kitty gives the bias to the second place, which the new window then leaves.
  ['left', 'launch --location=vsplit --bias=60'],
  ['up', 'launch --location=hsplit --bias=60'],
])('kitty: --size is the share of a new pane on the %s', async (direction, launch) => {
  const { code, calls } = await split('kitten', kitten(), ['--split', direction, '--size', '0.4'], KITTY);

  expect(code).toBe(0);
  expect(calls).toContain(`@ --to unix:/kitty ${launch}`);
});

test('kitty: splits the window the command runs in when another one has the focus', async () => {
  const { calls } = await split('kitten', kitten(2), ['--split', 'right'], KITTY);

  expect(calls.slice(2)).toEqual([
    '@ --to unix:/kitty focus-window --match id:1',
    '@ --to unix:/kitty launch --match window_id:1 --location=vsplit',
  ]);
});

test('kitty: without a socket, kitten may use the terminal', async () => {
  // Changing the terminal's mode stops a process outside the terminal's foreground group.
  const body = `stty -echo < /dev/tty || exit 1\n${kitten()}`;
  const { code, output } = await split('kitten', body, ['--split', 'right'], { KITTY_WINDOW_ID: '1' });

  expect({ code, output }).toEqual({ code: 0, output: '' });
});

test.each(['right', 'left', 'down', 'up'])('WezTerm: --size reaches a split %s', async (direction) => {
  const side = { right: 'right', left: 'left', down: 'bottom', up: 'top' }[direction];
  const { calls } = await split('wezterm', `echo '[{"pane_id":0}]'`, ['--split', direction, '--size', '0.4'], {
    WEZTERM_PANE: '0',
  });

  expect(calls.at(-1)).toBe(`cli split-pane --${side} --percent 40`);
});

test.each([
  // herdr's ratio is the share of the place on the left or on top, whichever pane is in it.
  ['right', 0.7],
  ['down', 0.7],
  ['left', 0.3],
  ['up', 0.3],
])('herdr: --size is the share of a new pane on the %s', async (direction, ratio) => {
  const body = `echo '{"result":{"pane":{"pane_id":"w1:p2"}}}'`;
  const { calls } = await split('herdr', body, ['--split', direction, '--size', '0.3'], { HERDR_PANE_ID: 'w1:p1' });

  expect(calls[0]).toContain(` --ratio ${ratio} `);
});

test('tmux: without passthrough it says so and opens no pane', async () => {
  const body = `case "$1" in show-options) echo off;; list-panes) printf 't\\t@0\\t%%0\\t\\n';; esac`;
  const { code, output, calls } = await split('tmux', body, ['--split', 'right'], { TMUX: '/tmux,1,0', TMUX_PANE: '%0' });

  expect(code).toBe(1);
  expect(output).toContain('set -g allow-passthrough on');
  expect(calls.filter((call) => call.startsWith('split-window'))).toEqual([]);
});

test.runIf(process.platform === 'linux')('Ghostty on Linux cannot be asked for a pane', async () => {
  const { code, output } = await split('osascript', '', ['--split', 'right'], { TERM: 'xterm-ghostty' });

  expect({ code, output }).toEqual({
    code: 1,
    output: 'terminal-markdown-render: could not open pane (unsupported terminal)\n',
  });
});
