import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: { NODE_ENV: 'test', DATABASE_FILE: ':memory:', UPLOAD_DIR: 'data/test-uploads', TOKEN_ENCRYPTION_KEY: '0'.repeat(64), AI_PROVIDER: 'mock', GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret', SEARCH_PROVIDER: 'serper', SERPER_API_KEY: 'test-serper', HUNTER_API_KEY: 'test-hunter', SEARCH_MAX_QUERIES: '14' },
    setupFiles: ['./test/setup.js'],
    fileParallelism: false,
  },
});
