import fs from 'node:fs';

import { expect, test } from './support/fixtures.ts';

test('raw scripts in a document never run', async ({ preview, screen, electron }) => {
  preview.write(
    'evil.md',
    [
      '# Evil',
      '',
      '<script>document.title = "ran"; document.body.textContent = "ran";</script>',
      '<img src="missing.png" onerror="document.title = \'ran\'">',
      '',
      'Still here.',
    ].join('\n'),
  );
  await preview.open('evil.md');

  await expect(screen.getByText('Still here.')).toBeVisible();
  await expect(electron).toHaveTitle('evil.md');
});

test('a deeply nested document shows a notice instead of hanging', async ({ preview, screen }) => {
  preview.write('deep.md', `${'> '.repeat(5000)}deep\n`);
  await preview.open('deep.md');

  await expect(screen.getByText('The document is nested too deeply to preview.')).toBeVisible();
});

test('a missing file shows a notice', async ({ preview, screen }) => {
  await preview.open('missing.md');

  await expect(screen.getByText('The file does not exist.')).toBeVisible();
});

test('a file over the size limit shows a notice', async ({ preview, screen }) => {
  const file = preview.write('huge.md', '# Huge\n');
  fs.truncateSync(file, 33 * 1024 * 1024);
  await preview.open('huge.md');

  await expect(screen.getByText('The file is too large to preview: over 32 MiB.')).toBeVisible();
});
