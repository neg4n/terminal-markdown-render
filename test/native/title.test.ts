import { expect, test } from 'vitest';

import { document, run, start, within } from './harness.ts';

test.each(['plan.md', 'żółw 🐢.md'])('%s opens, names the pane and quits', async (name) => {
  const app = start(document(name, '# Title\n\ntext\n'));
  await app.settle();
  expect(Buffer.from(app.output(), 'latin1').toString('utf8')).toContain(`\x1b]2;${name}`);
  app.press('q');
  expect(await within(app.exited, 3000, 'the app to quit')).toBe(0);
});

test('the debug output takes any text', async () => {
  const text = Array.from({ length: 40 }, (_, i) => `${'x'.repeat(i)}${'żółw 🐢 '.repeat(40)}`).join('\n\n');
  const app = start(document('żółw.md', `# Żółw\n\n${text}\n`), { env: { TMDR_DEBUG: '1' } });
  await app.settle();
  app.press('q');
  expect(await within(app.exited, 3000, 'the app to quit')).toBe(0);
});

test('an option that is not ASCII is an unknown option', () => {
  const { status, stderr } = run(['-é']);
  expect(stderr).toContain('Unknown option');
  expect(status).not.toBe(101);
});
