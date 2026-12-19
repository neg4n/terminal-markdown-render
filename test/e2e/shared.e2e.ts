import { expect, test } from './support/fixtures.ts';

// With TERMINAL_MARKDOWN_RENDER_SHARE=1 every preview started in the same environment is drawn by one Electron host,
// each in its own terminal.

// What the CLI writes to put a terminal back in order: the kitty keyboard flags popped, the cursor shown, the main screen.
const RESET = ['\x1b[<u', '\x1b[?25h', '\x1b[?1049l'];

test('two previews started together share one host and each takes its own keys', async ({ shared }) => {
  shared.write('one.md', '# One\n');
  shared.write('two.md', '# Two\n');

  const one = shared.start('one.md');
  const two = shared.start('two.md');

  await expect.poll(() => [one.title(), two.title()], { timeout: 20_000 }).toEqual(['one.md', 'two.md']);
  await expect.poll(() => one.frames > 0 && two.frames > 0, { message: 'both previews draw' }).toBe(true);
  await expect.poll(() => shared.hosts()).toHaveLength(1);

  one.press('q');
  await expect.poll(() => one.exitCode()).toBe(0);
  expect(two.exitCode()).toBeUndefined();

  two.resize(60, 20);
  await expect.poll(() => two.frame()?.width).toBe(600);
  two.press('ctrl+c');
  await expect.poll(() => two.exitCode()).toBe(0);
});

test('when the host dies, each preview resets its terminal and carries on alone', async ({ shared }) => {
  shared.write('one.md', '# One\n');
  shared.write('two.md', '# Two\n');
  const previews = [shared.start('one.md'), shared.start('two.md')];
  await expect
    .poll(() => previews.every((preview) => preview.frames > 0), { timeout: 20_000, message: 'both previews draw' })
    .toBe(true);
  const [host] = shared.hosts();
  const before = previews.map((preview) => ({ output: preview.output().length, frames: preview.frames }));

  process.kill(host!, 'SIGKILL');

  for (const [i, preview] of previews.entries()) {
    const { output, frames } = before[i]!;
    const after = () => preview.output().slice(output);
    await expect
      .poll(() => RESET.filter((sequence) => !after().includes(sequence)), { message: 'reset sequences not received' })
      .toEqual([]);
    await expect.poll(() => preview.frames, { timeout: 20_000, message: 'it draws again alone' }).toBeGreaterThan(frames);
    preview.press('q');
    await expect.poll(() => preview.exitCode()).toBe(0);
  }
});

test('a preview stopped by SIGTERM exits with 143', async ({ shared }) => {
  shared.write('one.md', '# One\n');
  const one = shared.start('one.md');
  await expect.poll(() => one.frames, { timeout: 20_000 }).toBeGreaterThan(0);

  one.signal('SIGTERM');

  await expect.poll(() => one.exitCode()).toBe(143);
});
