import { expect, test } from './support/fixtures.ts';

test('shows the document with its name in the terminal title and no tabs', async ({ preview, screen }) => {
  preview.write('notes.md', '# Groceries\n\nOat milk and **bread**.\n');
  const terminal = await preview.open('notes.md');

  await expect(screen.getByRole('heading', 'Groceries Permalink: Groceries')).toBeVisible();
  await expect(screen.getByText('Oat milk and bread.')).toBeVisible();
  await expect(screen.getByRole('navigation', 'Documents')).toBeHidden();
  await expect.poll(() => terminal.title()).toBe('notes.md');
});
