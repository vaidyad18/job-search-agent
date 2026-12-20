import { http, unwrap } from './client.js';

/** Background task runner (GET/POST /api/tasks). Maintenance tasks only: nothing here sends email. */
export const tasksApi = {
  summary: () => unwrap(http.get('/tasks/summary')),
  list: (params) => unwrap(http.get('/tasks', { params })),
  enqueue: (type, payload) => unwrap(http.post('/tasks', { type, payload })),
  retry: (id) => unwrap(http.post(`/tasks/${id}/retry`)),
};
