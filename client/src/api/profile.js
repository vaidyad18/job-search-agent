import { http, unwrap } from './client.js';

export const profileApi = {
  get: () => unwrap(http.get('/profile')),
  updateBasics: (patch) => unwrap(http.patch('/profile/basics', patch)),
  createItem: (section, data) => unwrap(http.post(`/profile/${section}`, data)),
  updateItem: (section, id, data) => unwrap(http.patch(`/profile/${section}/${id}`, data)),
  deleteItem: (section, id) => unwrap(http.delete(`/profile/${section}/${id}`)),
  listResumes: () => unwrap(http.get('/profile/resumes')),
  uploadResume: (file) => {
    const fd = new FormData();
    fd.append('resume', file);
    return unwrap(http.post('/profile/resumes', fd));
  },
  getResume: (id) => unwrap(http.get(`/profile/resumes/${id}`)),
  resumeFileUrl: (id) => `/api/profile/resumes/${id}/file`,
  activateResume: (id) => unwrap(http.post(`/profile/resumes/${id}/activate`)),
  deleteResume: (id) => unwrap(http.delete(`/profile/resumes/${id}`)),
  extractResume: (id) => unwrap(http.post(`/profile/resumes/${id}/extract`, null, { timeout: 120_000 })),
  importProfile: (data) => unwrap(http.post('/profile/import', data)),
};
