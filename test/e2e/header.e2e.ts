import { expect, test } from './support/fixtures.ts';

const sections = (count: number) =>
  Array.from({ length: count }, (_, i) => `## Chapter ${i + 1}\n\n${'Some text.\n\n'.repeat(8)}`).join('\n');

test('the header stays at the top while the reader scrolls', async ({ preview, screen }) => {
  preview.write('README.md', `# Project\n\n${sections(8)}`);
  await preview.open('README.md');

  await screen.getByRole('heading', 'Chapter 8 Permalink: Chapter 8').scrollIntoView();

  await expect(screen.getByRole('heading', 'Project Permalink: Project')).not.toBeInViewport();
  await expect(screen.getByRole('banner')).toBeInViewport();
});

test('the outline lists the headings, and choosing one goes there and closes it', async ({ preview, screen }) => {
  preview.write('README.md', `# Project\n\n${sections(3)}`);
  await preview.open('README.md');

  await screen.getByRole('button', 'Outline').tap();
  const outline = screen.getByRole('navigation', 'Outline');
  await expect(outline.getByRole('link')).toHaveCount(4);
  await expect(outline.getByRole('textbox', 'Filter headings')).toBeHidden();

  await outline.getByRole('link', 'Chapter 3').tap();

  await expect(screen.getByRole('heading', 'Chapter 3 Permalink: Chapter 3')).toBeInViewport();
  await expect(outline).toBeHidden();
});

test('the outline of eight headings or more can be filtered', async ({ preview, screen }) => {
  preview.write('README.md', `# Project\n\n${sections(7)}`);
  await preview.open('README.md');
  await screen.getByRole('button', 'Outline').tap();
  const outline = screen.getByRole('navigation', 'Outline');

  await outline.getByRole('textbox', 'Filter headings').fill('chapter 7');

  await expect(outline.getByRole('link')).toHaveCount(1);
  await expect(outline.getByRole('link', 'Chapter 7')).toBeVisible();
});
