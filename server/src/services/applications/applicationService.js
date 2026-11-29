import { getDb } from '../../db/connection.js';
import { applicationRepository } from '../../repositories/applicationRepository.js';
import { notFound } from '../../utils/errors.js';

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time

export const applicationService = {
  list: (q) => applicationRepository.list(q),

  async get(id) {
    const a = await applicationRepository.findById(id);
    if (!a) throw notFound('Application');
    const [history, interviews] = await Promise.all([applicationRepository.history(id), applicationRepository.interviews(id)]);
    return { ...a, history, interviews };
  },

  async getByJob(jobId) {
    const a = await applicationRepository.findByJobId(jobId);
    if (!a) throw notFound('Application');
    return this.get(a.id);
  },

  /** Partial update; status changes are recorded in history. Moving past "saved" sets applied_at if missing. */
  async update(id, patch) {
    const current = await applicationRepository.findById(id);
    if (!current) throw notFound('Application');
    const { status_note, ...data } = patch;
    await getDb().transaction(async (trx) => {
      if (data.status && data.status !== current.status) {
        await applicationRepository.addHistory({ application_id: id, from_status: current.status, to_status: data.status, note: status_note ?? null }, trx);
        if (data.status === 'applied' && !current.applied_at && data.applied_at === undefined) data.applied_at = today();
      }
      if (Object.keys(data).length) await applicationRepository.update(id, data, trx);
    });
    return this.get(id);
  },

  async addInterview(applicationId, data) {
    await this.get(applicationId);
    const interview = await applicationRepository.createInterview({ ...data, application_id: applicationId });
    await applicationRepository.update(applicationId, {});
    return interview;
  },

  async updateInterview(id, data) {
    if (!(await applicationRepository.findInterview(id))) throw notFound('Interview');
    return applicationRepository.updateInterview(id, data);
  },

  async deleteInterview(id) {
    if (!(await applicationRepository.deleteInterview(id))) throw notFound('Interview');
  },
};
