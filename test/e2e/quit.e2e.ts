import { expect, test } from './support/fixtures.ts';

const headings = (count: number) => Array.from({ length: count }, (_, i) => `## Part ${i + 1}\n\nText.\n`).join('\n');

for (const key of ['q', 'ctrl+c']) {
  test(`${key} quits with exit code 0`, async ({ preview, screen }) => {
    preview.write('notes.md', '# Notes\n');
    const terminal = await preview.open('notes.md');
    await expect(screen.getByRole('heading', 'Notes Permalink: Notes')).toBeVisible();

    terminal.press(key);

    await expect.poll(() => terminal.exitCode()).toBe(0);
  });
}

test('q typed into the outline filter is text, not quit', async ({ preview, screen }) => {
  preview.write('book.md', `# Book\n\n${headings(9)}`);
  const terminal = await preview.open('book.md');
  await screen.getByRole('button', 'Outline').tap();
  await expect(screen.getByRole('textbox', 'Filter headings')).toBeFocused();

  terminal.type('quote');

  await expect(screen.getByRole('textbox', 'Filter headings')).toHaveValue('quote');
  expect(terminal.exitCode()).toBeUndefined();
});
