import { taskQueue, taskRunnerStatus } from '../../tasks/index.js';
import { taskRepository } from '../../repositories/taskRepository.js';
import { peopleRunService, PEOPLE_TASK } from './peopleRunService.js';
import { conflict } from '../../utils/errors.js';

/**
 * API side of background people discovery (M7.2): queue a run, list/get runs, cancel. Runs execute in the background
 * task runner (src/tasks), never inside the HTTP request.
 */
export const peopleRunControl = {
  async start(jobId, { sources, include_excluded = false }) {
    const run = await peopleRunService.create(jobId, { trigger: 'background', options: { sources, include_excluded } });
    try {
      const { task, deduplicated } = await taskQueue.enqueue(PEOPLE_TASK, { run_id: run.id }, { dedupeKey: `${PEOPLE_TASK}:job:${jobId}` });
      // A leftover active task for this job (it belongs to another run): never attach this run to it.
      if (deduplicated) throw conflict('People discovery is already queued for this job.', { code: 'PEOPLE_RUN_ACTIVE', details: { task_id: task.id } });
      await peopleRunService.update(run.id, { task_id: task.id });
    } catch (err) {
      await peopleRunService.close(run.id, { status: 'failed', error: 'Could not queue the run' });
      throw err;
    }
    return { run: await peopleRunService.find(run.id), runner_running: taskRunnerStatus().running };
  },
  list: (jobId, opts) => peopleRunService.listForJob(jobId, opts),
  get: (id) => peopleRunService.get(id),
  cancel: (id) => peopleRunService.requestCancel(id, { cancelTask: (taskId) => taskRepository.cancel(taskId, new Date()) }),
};
