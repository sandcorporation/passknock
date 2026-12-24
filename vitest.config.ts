import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{protocol,server,extension,scripts}/test/**/*.test.ts'],
    // 벽시계 한도. 넘으면 한도를 올리지 않고 원인을 줄인다.
    testTimeout: 1_000,
    hookTimeout: 1_000,
    retry: 0,
  },
});
