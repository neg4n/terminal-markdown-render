import fs from 'node:fs';
import path from 'node:path';

import { electron } from '@e2e-dev/electron';
import type { E2EConfig } from 'e2e';

// The app runs on pixel's patched Electron, which pixel's install script downloads next to the package.
const pixel = fs.realpathSync(path.join(import.meta.dirname, 'node_modules', '@zenbu-labs', 'pixel'));
const executablePath =
  process.platform === 'darwin'
    ? path.join(pixel, 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'pixel')
    : path.join(pixel, 'electron', 'dist', 'pixel');

// As pixel's own launcher: headless ozone reports a 1x1 screen unless told otherwise.
const headless =
  process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
    ? ['--ozone-platform=headless', '--screen-info={8192x8192}']
    : [];

// The engine starts the app with a few of the run's variables only; a system that finds Electron's libraries through
// LD_LIBRARY_PATH needs it passed on.
const env: Record<string, string> = process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {};

export default {
  tests: 'test/e2e/**/*.e2e.ts',
  workers: 2,
  timeout: 60_000,
  actionTimeout: 10_000,
  trace: 'retain-on-failure',
  reporters: process.env.CI ? ['list', 'junit', 'markdown'] : ['list'],
  targets: [
    {
      name: 'preview',
      engine: electron({ executablePath, env }),
      app: { appPath: 'test/e2e/support/main.cjs', launchArguments: headless },
    },
  ],
} satisfies E2EConfig;
