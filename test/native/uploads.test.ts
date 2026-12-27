import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { document, sleep, start, tempDir, within } from './harness.ts';
import type { App } from './harness.ts';

// A frame that goes by shared memory or a temp file leaves an object that the terminal removes once it reads it. A
// terminal that stops reading must not leave the app sending frames without end, nor leave their objects behind.

// Node cannot open a POSIX shared memory object, so a few lines of C print which of the names still exist.
const SHM_EXISTING = `#include <fcntl.h>
#include <stdio.h>
#include <sys/mman.h>
#include <unistd.h>
int main(int argc, char **argv) {
  for (int i = 1; i < argc; i++) {
    int fd = shm_open(argv[i], O_RDONLY, 0);
    if (fd >= 0) { printf("%s\\n", argv[i]); close(fd); }
  }
  return 0;
}
`;

function shmExisting(names: readonly string[]): string[] {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'shm.c'), SHM_EXISTING);
  const cc = spawnSync('cc', ['-o', path.join(dir, 'shm'), path.join(dir, 'shm.c')], { encoding: 'utf8' });
  if (cc.status !== 0) throw new Error(`cc failed: ${cc.stderr}`);
  const run = spawnSync(path.join(dir, 'shm'), names, { encoding: 'utf8' });
  return run.stdout.split('\n').filter(Boolean);
}

// The name or path each frame handed over, from the transmissions' payloads.
const uploads = (output: string, medium: 's' | 't') =>
  [...output.matchAll(new RegExp(`\\x1b_G[^;\\x1b]*a=[Tt][^;\\x1b]*t=${medium}[^;\\x1b]*;([^\\x1b]*)`, 'g'))].map(([, b64 = '']) =>
    Buffer.from(b64, 'base64').toString('utf8'),
  );

async function uploadsAtLeast(app: App, medium: 's' | 't', count: number, timeoutMs: number): Promise<void> {
  await expect.poll(() => uploads(app.output(), medium).length, { timeout: timeoutMs, interval: 20 }).toBeGreaterThanOrEqual(count);
}

const MEDIA = [
  { medium: 'shm', code: 's', exists: (app: App, _dir: string) => shmExisting([...uploads(app.output(), 's'), `/tmdr-probe-${app.pid}`]) },
  { medium: 'file', code: 't', exists: (_app: App, dir: string) => fs.readdirSync(dir) },
] as const;

test.each(MEDIA)(
  'by $medium, a terminal that stops answering gets a frame once more, then nothing while the page is still',
  async ({ medium, code, exists }) => {
    const dir = tempDir();
    const app = start(document('notes.md', '# Notes\n'), {
      media: ['shm', 'file'],
      hangsAfterFirstImage: true,
      env: { TMDR_MEDIUM: medium, TMPDIR: dir },
    });
    await uploadsAtLeast(app, code, 1, 8000);
    const first = Date.now();

    // The first frame's ack waits 1.5 s, the next one's 3 s and the one after 6 s.
    await sleep(11_000 - (Date.now() - first));
    const sent = uploads(app.output(), code).length;
    expect(sent).toBeGreaterThanOrEqual(2);
    expect(sent).toBeLessThanOrEqual(3);
    await sleep(2000);
    expect(uploads(app.output(), code).length).toBe(sent);

    app.press('q');
    await within(app.exited, 5000, 'the exit');
    expect(exists(app, dir)).toEqual([]);
  },
);

const STOPS = [
  { stop: 'q', run: (app: App) => app.press('q') },
  { stop: 'SIGTERM', run: (app: App) => app.signal('SIGTERM') },
] as const;

test.each(MEDIA.flatMap((medium) => STOPS.map((stop) => ({ ...medium, ...stop }))))(
  'by $medium, no object of an unanswered frame is left after $stop',
  async ({ medium, code, exists, run }) => {
    const dir = tempDir();
    const app = start(document('notes.md', '# Notes\n'), {
      media: ['shm', 'file'],
      hangsAfterFirstImage: true,
      env: { TMDR_MEDIUM: medium, TMPDIR: dir },
    });
    // A frame, and one that replaced it after no ack came.
    await uploadsAtLeast(app, code, 2, 10_000);
    expect(exists(app, dir).length).toBeGreaterThan(0);

    run(app);
    await within(app.exited, 5000, 'the exit');

    expect(exists(app, dir)).toEqual([]);
  },
);
