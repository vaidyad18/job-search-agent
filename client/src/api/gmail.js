import { http, unwrap } from './client.js';

export const gmailApi = {
  status: () => unwrap(http.get('/gmail/status')),
  start: () => unwrap(http.post('/gmail/oauth/start')),
  // M8.3: only from "Enable reply detection", after its explanation: asks Google for the optional metadata permission
  startWithReplyDetection: () => unwrap(http.post('/gmail/oauth/start', { enable_replies: true })),
  disconnect: () => unwrap(http.post('/gmail/disconnect')),
  send: (outreachId, confirm_to) => unwrap(http.post(`/outreach/${outreachId}/send`, { confirm_to }, { timeout: 60_000 })),
  resolve: (outreachId, email_id, outcome) => unwrap(http.post(`/outreach/${outreachId}/emails/resolve`, { email_id, outcome })),
};
