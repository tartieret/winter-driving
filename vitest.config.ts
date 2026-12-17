import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'tests/validation/**/*.test.ts'],
    environment: 'node',
  },
});
