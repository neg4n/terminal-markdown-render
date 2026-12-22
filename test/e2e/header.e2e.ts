import { expect, test } from './support/fixtures.ts';

const sections = (count: number) =>
  Array.from({ length: count }, (_, i) => `## Chapter ${i + 1}\n\n${'Some text.\n\n'.repeat(8)}`).join('\n');

test('the outline button stays at the top while the reader scrolls', async ({ preview, screen }) => {
  preview.write('README.md', `# Project\n\n${sections(8)}`);
  await preview.open('README.md');

  await screen.getByRole('heading', 'Chapter 8 Permalink: Chapter 8').scrollIntoView();

  await expect(screen.getByRole('heading', 'Project Permalink: Project')).not.toBeInViewport();
  await expect(screen.getByRole('button', 'Outline')).toBeInViewport();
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

test('the text keeps its place at the side when a second document adds the tabs', async ({ preview, screen, electron }) => {
  preview.write('one.md', '# One\n\n[Next](two.md#end)\n');
  preview.write('two.md', `# Two\n\n${sections(8)}\n## End\n\n${'Some text.\n\n'.repeat(60)}`);
  await preview.open('one.md', { cols: 200, rows: 40 });
  const place = () =>
    electron.activeWindow().evaluate(() => {
      const { left, top } = document.querySelector('main > :is(h1, h2)')!.getBoundingClientRect();
      return { left, top: top + scrollY };
    });
  await expect.poll(place).toEqual({ left: 36, top: 28 });

  await screen.getByRole('link', 'Next').tap();

  await expect(screen.getByRole('navigation', 'Documents')).toBeVisible();
  await expect.poll(place).toEqual({ left: 36, top: 77 });
  // The heading the link names lands just below the tabs.
  const gap = () =>
    electron.activeWindow().evaluate(() => {
      const end = [...document.querySelectorAll('h2')].at(-1)!.getBoundingClientRect().top;
      return Math.round(end - document.querySelector('header')!.getBoundingClientRect().bottom);
    });
  await expect.poll(gap).toBe(1);
});
