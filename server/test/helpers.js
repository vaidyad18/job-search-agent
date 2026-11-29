import request from 'supertest';
import { createApp } from '../src/app.js';

const app = createApp();
/** supertest agent with the CSRF header applied to every request. */
export const api = {
  get: (url) => request(app).get(url),
  post: (url) => request(app).post(url).set('X-Requested-With', 'job-agent'),
  patch: (url) => request(app).patch(url).set('X-Requested-With', 'job-agent'),
  put: (url) => request(app).put(url).set('X-Requested-With', 'job-agent'),
  delete: (url) => request(app).delete(url).set('X-Requested-With', 'job-agent'),
  raw: () => request(app),
};
