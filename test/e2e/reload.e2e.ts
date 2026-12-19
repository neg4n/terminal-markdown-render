import { expect, test } from './support/fixtures.ts';

const lines = (count: number) => Array.from({ length: count }, (_, i) => `Line ${i}.\n`).join('\n');

test('saving the file updates the page where the reader is', async ({ preview, screen }) => {
  preview.write('draft.md', `# Draft\n\n${lines(80)}\n## Ending\n\nFirst ending.\n`);
  await preview.open('draft.md');
  await screen.getByRole('heading', 'Ending Permalink: Ending').scrollIntoView();

  preview.write('draft.md', `# Draft\n\n${lines(80)}\n## Ending\n\nSecond ending.\n`);

  await expect(screen.getByText('Second ending.')).toBeInViewport();
  await expect(screen.getByRole('heading', 'Draft Permalink: Draft')).not.toBeInViewport();
});

test('a file rewritten in place and shorter shows what it ends with', async ({ preview, screen }) => {
  preview.write('list.md', `# List\n\n${lines(40)}\nThe old last line.\n`);
  await preview.open('list.md');
  await expect(screen.getByText('The old last line.')).toBeAttached();

  preview.write('list.md', '# List\n\nOnly this is left.\n');

  await expect(screen.getByText('Only this is left.')).toBeVisible();
  await expect(screen.getByText('The old last line.')).toBeHidden();
});

test('a deleted file shows a notice and comes back when it is written again', async ({ preview, screen }) => {
  preview.write('todo.md', '# Todo\n\nWater the plants.\n');
  await preview.open('todo.md');
  await expect(screen.getByText('Water the plants.')).toBeVisible();

  preview.remove('todo.md');
  await expect(screen.getByText('The file does not exist.')).toBeVisible();

  preview.write('todo.md', '# Todo\n\nWater the plants again.\n');
  await expect(screen.getByText('Water the plants again.')).toBeVisible();
});
