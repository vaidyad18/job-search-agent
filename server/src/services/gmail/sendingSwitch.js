import { env } from '../../config/env.js';

/**
 * EMAIL_SENDING switch: when off, no email can leave the app (checked first in sendTrackedEmail, the single send path).
 * Default: off when NODE_ENV=production (deployment testing) until EMAIL_SENDING=enabled; on for local development.
 */
let override = null;
export const __setEmailSendingForTest = (v) => (override = v);
export const emailSendingEnabled = () => (override ?? env.EMAIL_SENDING_ENABLED);
