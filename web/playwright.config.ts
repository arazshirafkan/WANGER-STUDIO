import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';
import { MIC } from './e2e/fixtures.ts';

const port = Number(process.env.E2E_PORT ?? 8010);
/** Uses the browser already on this machine when there is one; CI installs its own. */
const system = process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium';
export default defineConfig({
  testDir: 'e2e', fullyParallel: true, workers: process.env.CI ? 2 : 3, timeout: 60_000, expect: { timeout: 8_000 },
  forbidOnly: !!process.env.CI, retries: 0, reporter: [['list']], globalSetup: './e2e/setup.ts',
  use: {
    baseURL: `http://localhost:${port}`, viewport: { width: 1440, height: 900 }, screenshot: 'only-on-failure', actionTimeout: 8_000, navigationTimeout: 10_000,
    launchOptions: { ...(existsSync(system) ? { executablePath: system } : {}), args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${MIC}`, '--autoplay-policy=no-user-gesture-required'] },
  },
  webServer: { command: `bash e2e/server.sh ${port}`, url: `http://localhost:${port}/ready`, reuseExistingServer: false, timeout: 90_000, stdout: 'ignore', stderr: 'pipe' },
});
