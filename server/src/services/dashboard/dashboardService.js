import { dashboardRepository } from '../../repositories/dashboardRepository.js';

export const dashboardService = {
  async summary(filters) {
    const [summary, dueFollowups, upcomingInterviews] = await Promise.all([dashboardRepository.summary(filters), dashboardRepository.dueFollowups(), dashboardRepository.upcomingInterviews()]);
    return { ...summary, dueFollowups, upcomingInterviews };
  },
  jobs: () => dashboardRepository.jobsOverview(),
  emailOutreach: () => dashboardRepository.emailOutreach(),
};
