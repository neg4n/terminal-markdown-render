import { expect, test } from './support/fixtures.ts';

const names = Array.from({ length: 7 }, (_, i) => `chapter-${i + 1}-of-the-book.md`);

test('tabs that do not fit go to the More menu and come back when the terminal widens', async ({ preview, screen }) => {
  names.forEach((name, i) => preview.write(name, `# Chapter ${i + 1}\n\n[Next](${names[i + 1] ?? names[0]})\n`));
  const terminal = await preview.open(names[0]!, { cols: 60, rows: 30 });
  for (let i = 2; i <= names.length; i++) {
    await screen.getByRole('link', 'Next').tap();
    await expect(screen.getByRole('heading', `Chapter ${i} Permalink: Chapter ${i}`)).toBeVisible();
  }
  const tabs = screen.getByRole('navigation', 'Documents');
  const more = tabs.getByRole('button', 'More items');

  await expect(tabs.getByText(names[6]!)).toBeInViewport();
  await expect(tabs.getByRole('link', names[0]!)).toBeHidden();
  await expect(more).toBeVisible();
  await more.tap();
  await expect(tabs.getByRole('group').getByRole('link')).toHaveCount(6);
  await more.tap();

  terminal.resize(360, 30);

  await expect(tabs.getByRole('link', names[0]!)).toBeVisible();
  await expect(tabs.getByText(names[6]!)).toBeInViewport();
});
