import { expect, test } from 'vitest';

import { document, start } from './harness.ts';
import { boxes } from './pixels.ts';

const vivid = (r: number, g: number, b: number) => Math.max(r, g, b) - Math.min(r, g, b) > 80;

// Without WebGPU, as on Linux, the same model runs on the CPU.
test('code blocks have colours', async () => {
  const app = start(document('code.md', '# Code\n\n```ts\nexport const answer: number = 42; // yes\n```\n'), { terminal: 'light' });

  const frame = await app.waitForFrame((page) => boxes(page, vivid).length > 0, 10_000);

  expect(boxes(frame, vivid)).toHaveLength(1);
});
