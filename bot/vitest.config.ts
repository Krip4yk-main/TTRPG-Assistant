import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Версія в логах — сталою: без неї кожен тест-файл питав би git (lib/version.ts).
    env: { APP_VERSION: '0.0.0-local' },
    // Константний «зараз» у всіх тестах (test/test-now.ts).
    setupFiles: ['test/clock.setup.ts'],
  },
});
