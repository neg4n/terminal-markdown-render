import { expect, test } from './support/fixtures.ts';
import type { Preview } from './support/fixtures.ts';

const heading = (name: string) => `${name} Permalink: ${name}`;

// Two documents that link to each other, the first long enough to scroll.
function twoDocuments(preview: Preview): void {
  const filler = Array.from({ length: 60 }, (_, i) => `Line ${i} of the guide.\n`).join('\n');
  preview.write('guide.md', `# Guide\n\n${filler}\n## Setup\n\nRead [the reference](reference.md).\n`);
  preview.write('reference.md', '# Reference\n\nBack to [the guide](guide.md).\n');
}

test('following a link opens the document in the same preview and adds a tab', async ({ preview, screen }) => {
  twoDocuments(preview);
  await preview.open('guide.md');

  await screen.getByRole('link', 'the reference').tap();

  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();
  const tabs = screen.getByRole('navigation', 'Documents');
  await expect(tabs.getByRole('link', 'guide.md')).toBeVisible();
  await expect(tabs).toContainText('reference.md');
});

test('clicking an earlier tab goes back to where the reader was', async ({ preview, screen }) => {
  twoDocuments(preview);
  await preview.open('guide.md');
  await screen.getByRole('link', 'the reference').tap();
  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();

  await screen.getByRole('navigation', 'Documents').getByRole('link', 'guide.md').tap();

  await expect(screen.getByRole('heading', heading('Setup'))).toBeInViewport();
  await expect(screen.getByRole('heading', heading('Guide'))).not.toBeInViewport();
});

test('a heading link scrolls to the heading', async ({ preview, screen }) => {
  const filler = Array.from({ length: 60 }, (_, i) => `Line ${i}.\n`).join('\n');
  preview.write('long.md', `# Top\n\n[Jump to the end](#the-end)\n\n${filler}\n## The end\n\nDone.\n`);
  await preview.open('long.md');
  await expect(screen.getByRole('heading', heading('The end'))).not.toBeInViewport();

  await screen.getByRole('link', 'Jump to the end').tap();

  await expect(screen.getByRole('heading', heading('The end'))).toBeInViewport();
});

test('an external link opens in the browser and the preview stays', async ({ preview, screen, electron }) => {
  preview.write('links.md', '# Links\n\nSee [the website](https://example.com/docs).\n');
  await preview.open('links.md');
  await electron.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (url: string) => void opened.push(url);
  });

  await screen.getByRole('link', 'the website').tap();

  await expect
    .poll(() => electron.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
    .toEqual(['https://example.com/docs']);
  await expect(screen.getByRole('heading', heading('Links'))).toBeVisible();
});

test('ctrl+o goes back and ctrl+i goes forward', async ({ preview, screen }) => {
  twoDocuments(preview);
  const terminal = await preview.open('guide.md');
  await screen.getByRole('link', 'the reference').tap();
  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();

  terminal.press('ctrl+o');
  await expect(screen.getByRole('heading', heading('Setup'))).toBeInViewport();

  terminal.press('ctrl+i');
  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();
});

// Without the Kitty keyboard protocol ctrl+i arrives as tab, so only going back has a key.
test('ctrl+o goes back in a terminal without the Kitty keyboard protocol', async ({ preview, screen }) => {
  twoDocuments(preview);
  const terminal = await preview.open('guide.md', { keyboard: 'legacy' });
  await screen.getByRole('link', 'the reference').tap();
  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();

  terminal.press('ctrl+o');

  await expect(screen.getByRole('heading', heading('Setup'))).toBeInViewport();
});

test("a browser's back and forward keys step through the history too", async ({ preview, screen }) => {
  twoDocuments(preview);
  const terminal = await preview.open('guide.md');
  await screen.getByRole('link', 'the reference').tap();
  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();

  terminal.press('alt+left');
  await expect(screen.getByRole('heading', heading('Setup'))).toBeInViewport();
  terminal.press('alt+right');
  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();
  terminal.press('ctrl+[');
  await expect(screen.getByRole('heading', heading('Setup'))).toBeInViewport();
  terminal.press('ctrl+]');
  await expect(screen.getByRole('heading', heading('Reference'))).toBeVisible();
});

// The terminal's palette sets the colour of a link, which can be the colour of the text, so the underline is what
// marks a link. The tabs and the outline are links too, and stay plain.
test('a link in the document is underlined even when its colour is the colour of the text', async ({ preview, electron }) => {
  preview.write('links.md', '# Links\n\nSee [the website](https://example.com/docs).\n\n## More\n\nThe end.\n');
  await preview.open('links.md', { background: 'grey' });

  const look = () =>
    electron.activeWindow().evaluate(() => {
      const decoration = (selector: string) => getComputedStyle(document.querySelector(selector)!).textDecorationLine;
      const link = getComputedStyle(document.querySelector('main a[href^="https:"]')!);
      return {
        link: link.textDecorationLine,
        sameColour: link.color === getComputedStyle(document.body).color,
        tab: decoration('.tab'),
        outline: decoration('.outline a[href]'),
      };
    });
  await expect.poll(look).toEqual({ link: 'underline', sameColour: true, tab: 'none', outline: 'none' });
});
