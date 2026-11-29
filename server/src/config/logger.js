import pino from 'pino';
import { env } from './env.js';

export const logger = pino({
  level: env.isTest ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      '*.access_token',
      '*.refresh_token',
      '*.password',
      '*.apiKey',
      '*.api_key',
      '*.token',
      '*.code_verifier',
      '*.email',
      '*.to_email',
    ],
    censor: '[REDACTED]',
  },
  transport: env.isDev ? { target: 'pino-pretty', options: { colorize: true, ignore: 'pid,hostname' } } : undefined,
});
