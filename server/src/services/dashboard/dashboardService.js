import { dashboardRepository } from '../../repositories/dashboardRepository.js';
import { dayBounds } from '../followups/schedule.js';

export const dashboardService = {
  async summary({ tz, ...filters } = {}) {
    const [summary, dueFollowups, upcomingInterviews] = await Promise.all([dashboardRepository.summary({ ...filters, dueBefore: dayBounds(tz).tomorrowStart }), dashboardRepository.dueFollowups(), dashboardRepository.upcomingInterviews()]);
    return { ...summary, dueFollowups, upcomingInterviews };
  },
  jobs: () => dashboardRepository.jobsOverview(),
  emailOutreach: () => dashboardRepository.emailOutreach(),
};
