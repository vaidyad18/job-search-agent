import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: { NODE_ENV: 'test', DATABASE_FILE: ':memory:', TOKEN_ENCRYPTION_KEY: '0'.repeat(64), AI_PROVIDER: 'mock' },
    setupFiles: ['./test/setup.js'],
    fileParallelism: false,
  },
});
