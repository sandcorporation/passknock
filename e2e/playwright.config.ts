import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // 시험 하나는 3초 안에 끝난다. 넘으면 한도를 늘리지 않고 원인을 줄인다.
  timeout: 3_000,
  reporter: [
    ['list'],
    ['./counts-reporter.ts'],
    ...(process.env.CI ? [['junit', { outputFile: '../test-results/e2e.xml' }] as const] : []),
  ],
  use: { trace: 'retain-on-failure' },
});
