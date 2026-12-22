import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // EMAIL_SENDING=enabled: the suite opts in explicitly so send-path tests reach the fake Gmail (the app default is off;
    // see test/emailSendingDefault.test.js). Sending needs a stored Gmail token, which tests only get from a fake Google
    // (__setGoogleFetch) using a placeholder client id; the database is in memory and reset before every test.
    env: { NODE_ENV: 'test', DATABASE_FILE: ':memory:', UPLOAD_DIR: 'data/test-uploads', TOKEN_ENCRYPTION_KEY: '0'.repeat(64), AI_PROVIDER: 'mock', GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret', SEARCH_PROVIDER: 'serper', SERPER_API_KEY: 'test-serper', HUNTER_API_KEY: 'test-hunter-key-not-real', TOMBA_API_KEY: 'test-tomba-key-not-real', TOMBA_API_SECRET: 'test-tomba-secret-not-real', TAVILY_API_KEY: 'test-tavily-key-not-real', SEARCH_MAX_QUERIES: '14', EMAIL_SENDING: 'enabled' },
    setupFiles: ['./test/setup.js'],
    fileParallelism: false,
  },
});
