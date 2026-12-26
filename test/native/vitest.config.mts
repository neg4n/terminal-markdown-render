import path from 'node:path';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: path.resolve(import.meta.dirname, '..', '..'),
  test: {
    include: ['test/native/**/*.test.ts'],
    globalSetup: ['test/native/global-setup.ts'],
    // Every test starts a process with its own WebKit views, and some assert how soon a frame comes.
    fileParallelism: false,
    testTimeout: 25_000,
  },
});
