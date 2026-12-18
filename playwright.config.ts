import { defineConfig, devices } from '@playwright/test';
import { loadEnv } from 'vite';

// The preview port comes from the worktree's .env (docs/workflow.md, section 5), so a run never
// reuses another worktree's preview server.
const env = { ...loadEnv('production', process.cwd(), ''), ...process.env };
const port = Number(env.PREVIEW_PORT ?? 4173);
// A machine with a preinstalled Chromium of another Playwright version can point to it.
const executablePath = env.PW_CHROMIUM_PATH;
// Software WebGL (SwiftShader through ANGLE), so the /?scene test renders on machines and CI runners
// without a GPU instead of falling back to the no-WebGL message.
const webglArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
// Firefox and WebKit run the @smoke tests only, and only when asked (PW_EXTRA_BROWSERS=1, set by
// `npm run test:smoke:all`; install them first with
// `npx playwright install firefox webkit`). CI and the default run use Chromium alone.
const extraBrowsers = env.PW_EXTRA_BROWSERS === '1';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: webglArgs, ...(executablePath ? { executablePath } : {}) },
      },
    },
    ...(extraBrowsers
      ? [
          { name: 'firefox', grep: /@smoke/, use: { ...devices['Desktop Firefox'] } },
          { name: 'webkit', grep: /@smoke/, use: { ...devices['Desktop Safari'] } },
        ]
      : []),
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${port} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
