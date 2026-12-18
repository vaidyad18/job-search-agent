import { http, unwrap } from './client.js';

export const authApi = {
  /** { required, authenticated, csrfToken?, expiresAt? } */
  session: () => unwrap(http.get('/auth/session')),
  login: (password) => unwrap(http.post('/auth/login', { password })),
  logout: () => unwrap(http.post('/auth/logout')),
};
